const productRows = document.querySelector('#product-rows');
const searchInput = document.querySelector('#search-input');
const filterSelect = document.querySelector('#filter-select');
const productDialog = document.querySelector('#product-dialog');
const stockDialog = document.querySelector('#stock-dialog');
const productForm = document.querySelector('#product-form');
const stockForm = document.querySelector('#stock-form');
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
let products = [];
let editingProduct = null;
let stockProduct = null;
let searchTimer;

document.querySelector('#today-label').textContent = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric'
}).format(new Date());

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers }
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function showToast(message, isError = false) {
  const toast = document.createElement('div');
  toast.className = `toast${isError ? ' error' : ''}`;
  toast.textContent = message;
  document.querySelector('#toast-region').append(toast);
  window.setTimeout(() => toast.remove(), 3500);
}

function stockStatus(product) {
  return product.stock <= product.low_stock_level ? 'low' : 'healthy';
}

function renderProducts() {
  document.querySelector('#result-count').textContent = `${products.length} ${products.length === 1 ? 'item' : 'items'}`;
  document.querySelector('#table-footer-copy').textContent = `Showing ${products.length} ${products.length === 1 ? 'product' : 'products'}`;
  document.querySelector('#nav-count').textContent = products.length;

  if (products.length === 0) {
    const isFiltered = searchInput.value.trim() || filterSelect.value === 'low';
    productRows.innerHTML = `<tr><td class="empty-cell" colspan="7"><div class="empty-state"><strong>${isFiltered ? 'No matching products' : 'Your inventory is ready'}</strong><span>${isFiltered ? 'Try another search or clear the filter.' : 'Add your first product to start tracking stock.'}</span></div></td></tr>`;
    return;
  }

  productRows.innerHTML = products.map((product, index) => {
    const low = stockStatus(product) === 'low';
    const fill = Math.min(100, Math.round(product.stock / Math.max(product.low_stock_level * 2, 1) * 100));
    const initial = escapeHtml(product.name.trim().charAt(0).toUpperCase());
    const palette = `color-${index % 5}`;
    return `<tr>
      <td><div class="product-cell"><span class="product-avatar ${palette}">${initial}</span><div><div class="product-name">${escapeHtml(product.name)}</div><div class="product-subtitle">Added ${escapeHtml(new Date(product.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }))}</div></div></div></td>
      <td><span class="sku-text">${escapeHtml(product.sku)}</span></td>
      <td><span class="category-tag">${escapeHtml(product.category)}</span></td>
      <td><span class="price-text">${currency.format(product.unit_price)}</span></td>
      <td><div class="stock-level"><span class="stock-track"><span class="stock-fill${low ? ' low' : ''}" style="display:block;width:${fill}%"></span></span><span class="stock-number">${product.stock}</span><span class="stock-reorder">/ ${product.low_stock_level}</span></div></td>
      <td><span class="status-pill${low ? ' low' : ''}">${low ? 'Low stock' : 'In stock'}</span></td>
      <td><div class="row-actions">
        <button class="action-button" type="button" data-action="stock" data-id="${product.id}" aria-label="Update stock for ${escapeHtml(product.name)}" title="Update stock"><svg viewBox="0 0 24 24" fill="none"><path d="M12 5v14m-7-7h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
        <button class="action-button" type="button" data-action="edit" data-id="${product.id}" aria-label="Edit ${escapeHtml(product.name)}" title="Edit product"><svg viewBox="0 0 24 24" fill="none"><path d="m14 5 5 5M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></button>
        <button class="action-button delete" type="button" data-action="delete" data-id="${product.id}" aria-label="Delete ${escapeHtml(product.name)}" title="Delete product"><svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14m-12 0 .8 13h8.4L17 7m-8-3h6l1 3H8l1-3Zm1 7v5m4-5v5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </div></td>
    </tr>`;
  }).join('');
}

async function loadInventory() {
  const query = new URLSearchParams();
  if (searchInput.value.trim()) query.set('q', searchInput.value.trim());
  if (filterSelect.value === 'low') query.set('status', 'low');
  const suffix = query.size ? `?${query}` : '';
  try {
    const [result, summary, movements] = await Promise.all([
      api(`/api/products${suffix}`),
      api('/api/dashboard'),
      api('/api/movements?limit=5')
    ]);
    products = result;
    renderProducts();
    renderSummary(summary);
    renderMovements(movements);
  } catch (error) {
    productRows.innerHTML = `<tr><td class="loading-cell" colspan="7">${escapeHtml(error.message)}</td></tr>`;
    showToast(error.message, true);
  }
}

function renderSummary(summary) {
  document.querySelector('#total-products').textContent = Number(summary.total_products).toLocaleString('en-US');
  document.querySelector('#total-units').textContent = Number(summary.total_units).toLocaleString('en-US');
  document.querySelector('#inventory-value').textContent = currency.format(summary.inventory_value);
  document.querySelector('#low-stock-count').textContent = Number(summary.low_stock_count).toLocaleString('en-US');
}

function renderMovements(movements) {
  const container = document.querySelector('#activity-list');
  if (!movements.length) {
    container.innerHTML = '<div class="activity-empty">Your stock movements will appear here.</div>';
    return;
  }
  const typeNames = { stock_in: 'Stock received', stock_out: 'Stock removed', adjustment: 'Stock adjusted' };
  container.innerHTML = movements.map((movement) => {
    const type = movement.movement_type === 'stock_in' ? 'in' : movement.movement_type === 'stock_out' ? 'out' : 'adjustment';
    const sign = movement.quantity_change > 0 ? '+' : '';
    const date = new Date(movement.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `<div class="activity-item">
      <span class="activity-icon ${type}">${type === 'in' ? '↓' : type === 'out' ? '↑' : '↔'}</span>
      <div class="activity-copy"><strong>${escapeHtml(typeNames[movement.movement_type])}</strong> · ${escapeHtml(movement.product_name)}<div class="activity-meta">${escapeHtml(movement.product_sku)}${movement.note ? ` · ${escapeHtml(movement.note)}` : ''} · ${escapeHtml(date)}</div></div>
      <span class="activity-quantity ${type}">${sign}${movement.quantity_change}</span>
    </div>`;
  }).join('');
}

function openProductDialog(product = null) {
  editingProduct = product;
  productForm.reset();
  productForm.elements.low_stock_level.value = product ? product.low_stock_level : 5;
  productForm.elements.opening_stock.value = '0';
  document.querySelector('#product-dialog-title').textContent = product ? 'Edit product' : 'Add a product';
  document.querySelector('#save-product-button').textContent = product ? 'Save changes' : 'Save product';
  document.querySelector('#opening-stock-field').hidden = Boolean(product);
  document.querySelector('#product-error').textContent = '';
  if (product) {
    productForm.elements.name.value = product.name;
    productForm.elements.sku.value = product.sku;
    productForm.elements.category.value = product.category;
    productForm.elements.unit_price.value = product.unit_price.toFixed(2);
  }
  productDialog.showModal();
  productForm.elements.name.focus();
}

function openStockDialog(product) {
  stockProduct = product;
  stockForm.reset();
  stockForm.elements.type.value = 'in';
  stockForm.elements.quantity.min = '1';
  stockForm.elements.quantity.value = '1';
  document.querySelectorAll('.movement-option').forEach((button) => button.classList.toggle('selected', button.dataset.type === 'in'));
  document.querySelector('#stock-product-summary').textContent = `${product.name} · ${product.stock} currently in stock`;
  document.querySelector('#stock-error').textContent = '';
  stockDialog.showModal();
}

document.querySelector('#add-product-button').addEventListener('click', () => openProductDialog());
document.querySelectorAll('.close-dialog').forEach((button) => button.addEventListener('click', () => {
  productDialog.close();
  stockDialog.close();
}));

productForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const values = new FormData(productForm);
  const body = {
    name: values.get('name'),
    sku: values.get('sku'),
    category: values.get('category'),
    unit_price: Number(values.get('unit_price')),
    low_stock_level: Number(values.get('low_stock_level'))
  };
  if (!editingProduct) body.opening_stock = Number(values.get('opening_stock'));
  const button = document.querySelector('#save-product-button');
  button.disabled = true;
  document.querySelector('#product-error').textContent = '';
  try {
    await api(editingProduct ? `/api/products/${editingProduct.id}` : '/api/products', {
      method: editingProduct ? 'PATCH' : 'POST',
      body: JSON.stringify(body)
    });
    productDialog.close();
    showToast(editingProduct ? 'Product details saved.' : 'Product added to your inventory.');
    await loadInventory();
  } catch (error) {
    document.querySelector('#product-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll('.movement-option').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('.movement-option').forEach((option) => option.classList.toggle('selected', option === button));
  stockForm.elements.type.value = button.dataset.type;
  stockForm.elements.quantity.min = button.dataset.type === 'adjustment' ? '-1000000000' : '1';
  stockForm.elements.quantity.value = button.dataset.type === 'adjustment' ? '0' : '1';
  stockForm.elements.quantity.placeholder = button.dataset.type === 'adjustment' ? 'Use a negative number to remove stock' : '';
}));

stockForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!stockProduct) return;
  const values = new FormData(stockForm);
  const button = document.querySelector('#save-stock-button');
  button.disabled = true;
  document.querySelector('#stock-error').textContent = '';
  try {
    await api(`/api/products/${stockProduct.id}/movements`, {
      method: 'POST',
      body: JSON.stringify({
        type: values.get('type'),
        quantity: Number(values.get('quantity')),
        note: values.get('note')
      })
    });
    stockDialog.close();
    showToast('Stock level updated.');
    await loadInventory();
  } catch (error) {
    document.querySelector('#stock-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

productRows.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const product = products.find((item) => item.id === Number(button.dataset.id));
  if (!product) return;
  if (button.dataset.action === 'edit') {
    openProductDialog(product);
  } else if (button.dataset.action === 'stock') {
    openStockDialog(product);
  } else if (button.dataset.action === 'delete') {
    if (!window.confirm(`Delete "${product.name}"? Its stock-movement history will be kept.`)) return;
    try {
      await api(`/api/products/${product.id}`, { method: 'DELETE' });
      showToast('Product removed. Its movement history was kept.');
      await loadInventory();
    } catch (error) {
      showToast(error.message, true);
    }
  }
});

searchInput.addEventListener('input', () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(loadInventory, 180);
});
filterSelect.addEventListener('change', loadInventory);

loadInventory();
