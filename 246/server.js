const http = require('node:http');
const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { DatabaseSync } = require('node:sqlite');

const publicDirectory = path.join(__dirname, 'public');

function createDatabase(filename = process.env.DB_PATH || path.join(__dirname, 'inventory.db')) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      sku TEXT NOT NULL COLLATE NOCASE UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      low_stock_level INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_level >= 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_sku TEXT NOT NULL,
      product_name TEXT NOT NULL,
      movement_type TEXT NOT NULL CHECK (movement_type IN ('stock_in', 'stock_out', 'adjustment')),
      quantity_change INTEGER NOT NULL CHECK (quantity_change <> 0),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_products_name ON products(name COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_movements_created_at ON stock_movements(created_at DESC);
  `);
  return db;
}

function inTransaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new HttpError(400, `${label} is required and must be at most ${maxLength} characters.`);
  }
  return value.trim();
}

function requireInteger(value, label, { minimum = 0, maximum = 1000000000 } = {}) {
  const number = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim()
      ? Number(value)
      : Number.NaN;
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new HttpError(400, `${label} must be a whole number between ${minimum} and ${maximum}.`);
  }
  return number;
}

function requirePrice(value) {
  const price = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim()
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(price) || price < 0 || price > 1000000000) {
    throw new HttpError(400, 'Unit price must be a non-negative amount no greater than 1,000,000,000.');
  }
  return Math.round(price * 100);
}

function productInput(body, includeOpeningStock) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'A product object is required.');
  }
  const product = {
    sku: requireText(body.sku, 'SKU', 64).toUpperCase(),
    name: requireText(body.name, 'Product name', 160),
    category: requireText(body.category, 'Category', 100),
    priceCents: requirePrice(body.unit_price),
    lowStockLevel: requireInteger(body.low_stock_level ?? 5, 'Low-stock level')
  };
  if (includeOpeningStock) {
    product.openingStock = requireInteger(body.opening_stock ?? 0, 'Opening stock');
  }
  return product;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function productById(db, id) {
  return db.prepare(`
    SELECT id, sku, name, category, price_cents / 100.0 AS unit_price,
           stock, low_stock_level, created_at, updated_at
    FROM products WHERE id = ?
  `).get(id);
}

function insertMovement(db, product, movementType, quantityChange, note) {
  db.prepare(`
    INSERT INTO stock_movements
      (product_id, product_sku, product_name, movement_type, quantity_change, note)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(product.id, product.sku, product.name, movementType, quantityChange, note);
}

function parseId(value) {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new HttpError(400, 'A valid product ID is required.');
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    throw new HttpError(400, 'A valid product ID is required.');
  }
  return id;
}

async function readJson(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 1024 * 1024) {
      throw new HttpError(413, 'Request body is too large.');
    }
  }
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(data));
}

function sendError(response, error) {
  if (error instanceof HttpError) {
    sendJson(response, error.status, { error: error.message });
    return;
  }
  if (error.errcode === 2067) {
    sendJson(response, 409, { error: 'That SKU is already in use.' });
    return;
  }
  console.error(error);
  sendJson(response, 500, { error: 'An unexpected server error occurred.' });
}

async function serveStatic(pathname, response, staticDir) {
  const files = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8']
  };
  const file = files[pathname];
  if (!file) {
    sendJson(response, 404, { error: 'Not found.' });
    return;
  }
  try {
    const contents = await readFile(path.join(staticDir, file[0]));
    response.writeHead(200, {
      'Content-Type': file[1],
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(contents);
  } catch (error) {
    sendError(response, error);
  }
}

function createInventoryServer({ db = createDatabase(), staticDir = publicDirectory } = {}) {
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const { pathname } = url;

      if (pathname.startsWith('/api/')) {
        if (request.method === 'GET' && pathname === '/api/products') {
          const query = (url.searchParams.get('q') || '').trim();
          const status = url.searchParams.get('status');
          const conditions = [];
          const params = [];
          if (query) {
            conditions.push('(name LIKE ? OR sku LIKE ? OR category LIKE ?)');
            const term = `%${query}%`;
            params.push(term, term, term);
          }
          if (status === 'low') {
            conditions.push('stock <= low_stock_level');
          }
          const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
          const products = db.prepare(`
            SELECT id, sku, name, category, price_cents / 100.0 AS unit_price,
                   stock, low_stock_level, created_at, updated_at
            FROM products ${where}
            ORDER BY name COLLATE NOCASE
          `).all(...params);
          sendJson(response, 200, products);
          return;
        }

        if (request.method === 'GET' && pathname === '/api/dashboard') {
          const summary = db.prepare(`
            SELECT COUNT(*) AS total_products,
                   COALESCE(SUM(stock), 0) AS total_units,
                   COALESCE(SUM(stock * price_cents), 0) / 100.0 AS inventory_value,
                   COALESCE(SUM(CASE WHEN stock <= low_stock_level THEN 1 ELSE 0 END), 0) AS low_stock_count
            FROM products
          `).get();
          sendJson(response, 200, summary);
          return;
        }

        if (request.method === 'GET' && pathname === '/api/movements') {
          const limitValue = Number(url.searchParams.get('limit') || 8);
          const limit = Number.isInteger(limitValue) ? Math.max(1, Math.min(50, limitValue)) : 8;
          const movements = db.prepare(`
            SELECT id, product_id, product_sku, product_name, movement_type,
                   quantity_change, note, created_at
            FROM stock_movements
            ORDER BY id DESC
            LIMIT ?
          `).all(limit);
          sendJson(response, 200, movements);
          return;
        }

        const productMatch = pathname.match(/^\/api\/products\/([^/]+)$/);
        const movementMatch = pathname.match(/^\/api\/products\/([^/]+)\/movements$/);

        if (movementMatch && request.method === 'POST') {
          const id = parseId(movementMatch[1]);
          const body = await readJson(request);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'A stock movement object is required.');
          }
          if (!['in', 'out', 'adjustment'].includes(body.type)) {
            throw new HttpError(400, 'Movement type must be in, out, or adjustment.');
          }
          const quantity = requireInteger(
            body.quantity,
            body.type === 'adjustment' ? 'Adjustment quantity' : 'Quantity',
            { minimum: body.type === 'adjustment' ? -1000000000 : 1 }
          );
          if (quantity === 0) {
            throw new HttpError(400, 'Adjustment quantity cannot be zero.');
          }
          const change = body.type === 'in' ? quantity : body.type === 'out' ? -quantity : quantity;
          const note = body.note === undefined || body.note === '' ? '' : requireText(body.note, 'Note', 240);
          const product = inTransaction(db, () => {
            const current = productById(db, id);
            if (!current) {
              throw new HttpError(404, 'Product not found.');
            }
            if (current.stock + change < 0) {
              throw new HttpError(409, 'There is not enough stock for that adjustment.');
            }
            db.prepare(`
              UPDATE products
              SET stock = stock + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE id = ?
            `).run(change, id);
            const updated = productById(db, id);
            const movementType = body.type === 'in' ? 'stock_in' : body.type === 'out' ? 'stock_out' : 'adjustment';
            insertMovement(db, updated, movementType, change, note);
            return updated;
          });
          sendJson(response, 201, product);
          return;
        }

        if (productMatch) {
          const id = parseId(productMatch[1]);
          if (request.method === 'PATCH') {
            const body = await readJson(request);
            const product = productInput(body, false);
            const exists = productById(db, id);
            if (!exists) {
              throw new HttpError(404, 'Product not found.');
            }
            db.prepare(`
              UPDATE products
              SET sku = ?, name = ?, category = ?, price_cents = ?, low_stock_level = ?,
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE id = ?
            `).run(product.sku, product.name, product.category, product.priceCents, product.lowStockLevel, id);
            sendJson(response, 200, productById(db, id));
            return;
          }
          if (request.method === 'DELETE') {
            const result = db.prepare('DELETE FROM products WHERE id = ?').run(id);
            if (result.changes === 0) {
              throw new HttpError(404, 'Product not found.');
            }
            sendJson(response, 200, { deleted: true });
            return;
          }
          if (request.method === 'GET') {
            const product = productById(db, id);
            if (!product) {
              throw new HttpError(404, 'Product not found.');
            }
            sendJson(response, 200, product);
            return;
          }
        }

        if (pathname === '/api/products' && request.method === 'POST') {
          const product = productInput(await readJson(request), true);
          const created = inTransaction(db, () => {
            const result = db.prepare(`
              INSERT INTO products (sku, name, category, price_cents, stock, low_stock_level)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(
              product.sku,
              product.name,
              product.category,
              product.priceCents,
              product.openingStock,
              product.lowStockLevel
            );
            const newProduct = productById(db, Number(result.lastInsertRowid));
            if (product.openingStock > 0) {
              insertMovement(db, newProduct, 'stock_in', product.openingStock, 'Opening stock');
            }
            return newProduct;
          });
          sendJson(response, 201, created);
          return;
        }
      }

      if (request.method === 'GET' && !pathname.startsWith('/api/')) {
        await serveStatic(pathname, response, staticDir);
        return;
      }

      sendJson(response, 404, { error: 'Not found.' });
    } catch (error) {
      sendError(response, error);
    }
  });
  return { server, db };
}

if (require.main === module) {
  const { server } = createInventoryServer();
  const port = Number(process.env.PORT || 3000);
  server.listen(port, '127.0.0.1', () => {
    console.log(`Inventory system running at http://localhost:${port}`);
  });
}

module.exports = { createDatabase, createInventoryServer };
