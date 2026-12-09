const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase, createInventoryServer } = require('../server');

async function withServer(run) {
  const db = createDatabase(':memory:');
  const { server } = createInventoryServer({ db });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
}

async function request(baseUrl, route, { method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

const productDetails = {
  sku: 'MUG-001',
  name: 'Ceramic mug',
  category: 'Home',
  unit_price: 12.5,
  opening_stock: 8,
  low_stock_level: 3
};

test('creates products, records opening stock, and calculates dashboard totals', async () => {
  await withServer(async (baseUrl) => {
    const created = await request(baseUrl, '/api/products', { method: 'POST', body: productDetails });
    assert.equal(created.status, 201);
    assert.equal(created.body.stock, 8);
    assert.equal(created.body.unit_price, 12.5);

    const dashboard = await request(baseUrl, '/api/dashboard');
    assert.deepEqual(dashboard.body, {
      total_products: 1,
      total_units: 8,
      inventory_value: 100,
      low_stock_count: 0
    });
    const movements = await request(baseUrl, '/api/movements');
    assert.equal(movements.body.length, 1);
    assert.equal(movements.body[0].movement_type, 'stock_in');
    assert.equal(movements.body[0].quantity_change, 8);
  });
});

test('rejects duplicate SKUs regardless of letter case', async () => {
  await withServer(async (baseUrl) => {
    await request(baseUrl, '/api/products', { method: 'POST', body: productDetails });
    const duplicate = await request(baseUrl, '/api/products', {
      method: 'POST',
      body: { ...productDetails, sku: 'mug-001' }
    });
    assert.equal(duplicate.status, 409);
    assert.match(duplicate.body.error, /SKU is already in use/);
  });
});

test('edits product details without changing its current stock', async () => {
  await withServer(async (baseUrl) => {
    const created = await request(baseUrl, '/api/products', {
      method: 'POST',
      body: { ...productDetails, opening_stock: 6 }
    });
    const updated = await request(baseUrl, `/api/products/${created.body.id}`, {
      method: 'PATCH',
      body: {
        sku: 'MUG-002',
        name: 'Large ceramic mug',
        category: 'Kitchen',
        unit_price: 15,
        low_stock_level: 4
      }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, 'Large ceramic mug');
    assert.equal(updated.body.stock, 6);

    const search = await request(baseUrl, '/api/products?q=MUG-002');
    assert.equal(search.body.length, 1);
    assert.equal(search.body[0].unit_price, 15);
  });
});

test('stock movements enforce available quantity and update low-stock reporting', async () => {
  await withServer(async (baseUrl) => {
    const created = await request(baseUrl, '/api/products', { method: 'POST', body: productDetails });
    const id = created.body.id;
    const insufficient = await request(baseUrl, `/api/products/${id}/movements`, {
      method: 'POST',
      body: { type: 'out', quantity: 9 }
    });
    assert.equal(insufficient.status, 409);

    const removed = await request(baseUrl, `/api/products/${id}/movements`, {
      method: 'POST',
      body: { type: 'out', quantity: 6, note: 'Order fulfilled' }
    });
    assert.equal(removed.status, 201);
    assert.equal(removed.body.stock, 2);

    const adjusted = await request(baseUrl, `/api/products/${id}/movements`, {
      method: 'POST',
      body: { type: 'adjustment', quantity: -1 }
    });
    assert.equal(adjusted.body.stock, 1);

    const lowStock = await request(baseUrl, '/api/products?status=low');
    assert.equal(lowStock.body.length, 1);
    const dashboard = await request(baseUrl, '/api/dashboard');
    assert.equal(dashboard.body.low_stock_count, 1);
  });
});

test('rejects invalid product and movement input without changing inventory', async () => {
  await withServer(async (baseUrl) => {
    const invalid = await request(baseUrl, '/api/products', {
      method: 'POST',
      body: { ...productDetails, unit_price: '' }
    });
    assert.equal(invalid.status, 400);

    const created = await request(baseUrl, '/api/products', {
      method: 'POST',
      body: { ...productDetails, opening_stock: 2 }
    });
    const zeroAdjustment = await request(baseUrl, `/api/products/${created.body.id}/movements`, {
      method: 'POST',
      body: { type: 'adjustment', quantity: 0 }
    });
    assert.equal(zeroAdjustment.status, 400);

    const products = await request(baseUrl, '/api/products');
    assert.equal(products.body.length, 1);
    assert.equal(products.body[0].stock, 2);
  });
});

test('product deletion preserves stock movement history', async () => {
  await withServer(async (baseUrl) => {
    const created = await request(baseUrl, '/api/products', { method: 'POST', body: productDetails });
    const removed = await request(baseUrl, `/api/products/${created.body.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const products = await request(baseUrl, '/api/products');
    const movements = await request(baseUrl, '/api/movements');
    assert.equal(products.body.length, 0);
    assert.equal(movements.body.length, 1);
    assert.equal(movements.body[0].product_name, 'Ceramic mug');
  });
});

test('serves the inventory application without a database-backed external dependency', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Your inventory/);
  });
});
