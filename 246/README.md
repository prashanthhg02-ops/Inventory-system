# Stockroom inventory system

A small, local inventory management app. It uses SQLite for durable product and stock-movement storage and Node.js built-ins for the web server; no npm packages or database server are required.

## Requirements

- Node.js 22.5 or later (`node:sqlite` is built in).

## Run

```powershell
npm start
```

Open [http://localhost:3000](http://localhost:3000). The app creates `inventory.db` in the project directory on first run. Set `PORT` to change the HTTP port or `DB_PATH` to choose a different SQLite file.

## Features

- Create, edit, search, filter, and delete products.
- Track opening stock, receive stock, remove stock, and make signed adjustments.
- Configure per-product low-stock alert levels.
- View inventory totals, current stock value, and recent movement history.
- Preserve movement history when a product is deleted.

## API

- `GET /api/dashboard`
- `GET /api/products?q=term&status=low`
- `GET /api/products/:id`
- `POST /api/products`
- `PATCH /api/products/:id`
- `DELETE /api/products/:id`
- `GET /api/movements?limit=8`
- `POST /api/products/:id/movements`

Product creation accepts `sku`, `name`, `category`, `unit_price`, and optional `opening_stock` and `low_stock_level`. Movement requests accept `type` (`in`, `out`, or `adjustment`), `quantity`, and optional `note`. Adjustment quantities can be positive or negative; stock cannot go below zero.

## Tests

```powershell
npm test
```
