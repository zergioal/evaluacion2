
let db;

// Helpers promisificados para usar con async/await
const reqToPromise = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const trans = (stores, mode = "readonly") => db.transaction(stores, mode);

// ---------- Apertura / Creación ----------
document.addEventListener("DOMContentLoaded", async () => {
  try {
    const openReq = indexedDB.open("TiendaDB", 1);

    openReq.onupgradeneeded = (e) => {
      const idb = e.target.result;

      // Store: categorias
      if (!idb.objectStoreNames.contains("categorias")) {
        const cat = idb.createObjectStore("categorias", {
          keyPath: "id",
          autoIncrement: true,
        });
        cat.createIndex("nombre", "nombre", { unique: false });
      }

      // Store: productos
      if (!idb.objectStoreNames.contains("productos")) {
        const prod = idb.createObjectStore("productos", {
          keyPath: "id",
          autoIncrement: true,
        });
        // guardamos además de categoriaId el nombre “cacheado” para mostrar rápido
        prod.createIndex("categoriaId", "categoriaId", { unique: false });
        prod.createIndex("nombre", "nombre", { unique: false });
      }
    };

    db = await reqToPromise(openReq);

    // Enlaces de UI
    hookUI();

    // Primera carga
    await refreshCategoriasSelect();
    await renderTablaProductos();
  } catch (err) {
    console.error("Error abriendo DB:", err);
    alert("No se pudo abrir IndexedDB en este navegador.");
  }
});

/*   Enlaces a elementos del DOM  */
const $ = (sel, root = document) => root.querySelector(sel);

function hookUI() {
  // Panel Categorías (scoped por panel)
  const panelCategorias = $(".panel-categorias");
  const btnCatAgregar = $(".btn-agregar", panelCategorias);
  const btnCatActualizar = $(".btn-actualizar", panelCategorias);
  const btnCatBorrar = $(".btn-borrar", panelCategorias);

  btnCatAgregar.addEventListener("click", onAgregarCategoria);
  btnCatActualizar.addEventListener("click", onActualizarCategoria);
  btnCatBorrar.addEventListener("click", onBorrarCategoria);

  // Panel Productos
  const panelProductos = $(".panel-productos");
  const btnProdAgregar = $(".btn-agregar", panelProductos);
  btnProdAgregar.addEventListener("click", onAgregarProducto);

  // Tabla (delegación para botones de filas)
  const tbody = $(".tabla tbody");
  tbody.addEventListener("click", onTablaClick);
}

/*  CATEGORÍAS */
async function onAgregarCategoria() {
  const nombre = $("#cat-nombre").value.trim();
  const descripcion = $("#cat-desc").value.trim();

  if (!nombre) {
    alert("Ingresa un nombre de categoría");
    return;
  }

  const tx = trans(["categorias"], "readwrite");
  const store = tx.objectStore("categorias");
  await reqToPromise(store.add({ nombre, descripcion }));

  await tx.complete?.();
  $("#cat-nombre").value = "";
  $("#cat-desc").value = "";
  await refreshCategoriasSelect();
}

async function onActualizarCategoria() {
  const nombre = $("#cat-nombre").value.trim();
  const descripcion = $("#cat-desc").value.trim();

  if (!nombre) {
    alert("Escribe el nombre de la categoría que quieres actualizar.");
    return;
  }

  // Buscar primera coincidencia por nombre
  const tx = trans(["categorias", "productos"], "readwrite");
  const catStore = tx.objectStore("categorias");
  const idx = catStore.index("nombre");

  const catCursorReq = idx.openCursor(IDBKeyRange.only(nombre));
  const cursor = await reqToPromise(catCursorReq);

  if (!cursor) {
    alert("No se encontró la categoría con ese nombre.");
    return;
  }

  const cat = cursor.value;
  const nuevoNombre =
    prompt("Nuevo nombre de categoría:", cat.nombre) ?? cat.nombre;
  const nuevaDesc =
    descripcion || prompt("Nueva descripción:", cat.descripcion || "") || "";
  const oldNombre = cat.nombre;

  cat.nombre = nuevoNombre.trim() || oldNombre;
  cat.descripcion = nuevaDesc;

  await reqToPromise(cursor.update(cat));

  // Sincronizar productos que tengan esta categoría
  const prodStore = tx.objectStore("productos");
  const idxProd = prodStore.index("categoriaId");
  const prodCurReq = idxProd.openCursor(IDBKeyRange.only(cat.id));

  // Recorremos todos los productos con esa categoriaId
  await new Promise((resolve, reject) => {
    prodCurReq.onsuccess = (e) => {
      const c = e.target.result;
      if (c) {
        const p = c.value;
        p.categoriaNombre = cat.nombre;
        c.update(p);
        c.continue();
      } else {
        resolve();
      }
    };
    prodCurReq.onerror = () => reject(prodCurReq.error);
  });

  await tx.complete?.();
  await refreshCategoriasSelect();
  await renderTablaProductos();
}

async function onBorrarCategoria() {
  const nombre = $("#cat-nombre").value.trim();

  if (!nombre) {
    alert("Escribe el nombre de la categoría que quieres borrar.");
    return;
  }

  const tx = trans(["categorias", "productos"], "readwrite");
  const catStore = tx.objectStore("categorias");
  const idx = catStore.index("nombre");

  const catCurReq = idx.openCursor(IDBKeyRange.only(nombre));
  const cursor = await reqToPromise(catCurReq);

  if (!cursor) {
    alert("No se encontró la categoría con ese nombre.");
    return;
  }

  const catId = cursor.value.id;
  await reqToPromise(cursor.delete());

  // Desasignar categoría en productos que la usaban
  const prodStore = tx.objectStore("productos");
  const idxProd = prodStore.index("categoriaId");
  const prodCurReq = idxProd.openCursor(IDBKeyRange.only(catId));

  await new Promise((resolve, reject) => {
    prodCurReq.onsuccess = (e) => {
      const c = e.target.result;
      if (c) {
        const p = c.value;
        p.categoriaId = null;
        p.categoriaNombre = "(Sin categoría)";
        c.update(p);
        c.continue();
      } else {
        resolve();
      }
    };
    prodCurReq.onerror = () => reject(prodCurReq.error);
  });

  await tx.complete?.();
  $("#cat-nombre").value = "";
  $("#cat-desc").value = "";
  await refreshCategoriasSelect();
  await renderTablaProductos();
}

async function refreshCategoriasSelect() {
  const select = $("#prod-cat");
  // Guardamos selección actual (si existiera)
  const prev = select.value;

  // Limpiar y volver a llenar
  select.innerHTML = "";
  const tx = trans(["categorias"], "readonly");
  const store = tx.objectStore("categorias");
  const all = await reqToPromise(store.getAll());

  // Si no hay categorías, añadimos una opción placeholder
  if (!all || all.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "-- sin categorías --";
    select.appendChild(opt);
    return;
  }

  for (const c of all) {
    const opt = document.createElement("option");
    opt.value = String(c.id);
    opt.textContent = c.nombre;
    select.appendChild(opt);
  }

  // Restaurar selección si sigue existiendo
  if ([...select.options].some((o) => o.value === prev)) {
    select.value = prev;
  }
}

/*    PRODUCTOS    */
async function onAgregarProducto() {
  const nombre = $("#prod-nombre").value.trim();
  const precioStr = $("#prod-precio").value.trim();
  const catValue = $("#prod-cat").value;

  if (!nombre || !precioStr) {
    alert("Completa nombre y precio del producto.");
    return;
  }

  const precio = parseFloat(precioStr);
  if (Number.isNaN(precio) || precio < 0) {
    alert("Precio inválido.");
    return;
  }

  // Obtenemos el nombre de la categoría seleccionada
  let categoriaId = catValue ? Number(catValue) : null;
  let categoriaNombre = "(Sin categoría)";
  if (categoriaId) {
    const txc = trans(["categorias"], "readonly");
    const catStore = txc.objectStore("categorias");
    const cat = await reqToPromise(catStore.get(categoriaId));
    if (cat) {
      categoriaNombre = cat.nombre;
    } else {
      // Si el id ya no existe
      categoriaId = null;
    }
  }

  const tx = trans(["productos"], "readwrite");
  const store = tx.objectStore("productos");
  await reqToPromise(
    store.add({ nombre, precio, categoriaId, categoriaNombre })
  );
  await tx.complete?.();

  // Reset inputs
  $("#prod-nombre").value = "";
  $("#prod-precio").value = "";

  await renderTablaProductos();
}

/*   TABLA - LISTADO y Acciones     */

async function renderTablaProductos() {
  const tbody = $(".tabla tbody");
  tbody.innerHTML = ""; // limpiar

  const tx = trans(["productos"], "readonly");
  const store = tx.objectStore("productos");
  const productos = await reqToPromise(store.getAll());

  for (const p of productos) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHTML(p.nombre)}</td>
      <td>${Number(p.precio).toString()}</td>
      <td>${escapeHTML(p.categoriaNombre || "(Sin categoría)")}</td>
      <td>
        <button type="button" class="btn-actualizar" data-id="${p.id}">Actualizar</button>
        <button type="button" class="btn-borrar" data-id="${p.id}">Borrar</button>
      </td>
    `;
    tbody.appendChild(tr);
  }
}

function onTablaClick(e) {
  const btn = e.target.closest("button");
  if (!btn) return;

  const id = Number(btn.dataset.id);
  if (!id) return;

  if (btn.classList.contains("btn-borrar")) {
    borrarProducto(id);
  } else if (btn.classList.contains("btn-actualizar")) {
    actualizarProducto(id);
  }
}

async function borrarProducto(id) {
  if (!confirm("¿Borrar este producto?")) return;
  const tx = trans(["productos"], "readwrite");
  await reqToPromise(tx.objectStore("productos").delete(id));
  await tx.complete?.();
  await renderTablaProductos();
}

async function actualizarProducto(id) {
  const tx = trans(["productos", "categorias"], "readwrite");
  const prodStore = tx.objectStore("productos");
  const prod = await reqToPromise(prodStore.get(id));
  if (!prod) return;

  const nuevoNombre = prompt("Nombre:", prod.nombre);
  if (nuevoNombre === null) return; // cancel

  const nuevoPrecioStr = prompt("Precio:", String(prod.precio));
  if (nuevoPrecioStr === null) return;

  const nuevoPrecio = parseFloat(nuevoPrecioStr);
  if (Number.isNaN(nuevoPrecio) || nuevoPrecio < 0) {
    alert("Precio inválido.");
    return;
  }

  // Elegir categoría (simple): mostramos lista con IDs:Nombre
  const cats = await reqToPromise(tx.objectStore("categorias").getAll());
  let catMap = cats.map((c) => `${c.id}:${c.nombre}`).join(" | ");
  if (catMap.length === 0) catMap = "0:(Sin categoría)";
  const nuevaCat = prompt(
    `Categoría (elige id): ${catMap}`,
    prod.categoriaId ? String(prod.categoriaId) : "0"
  );
  if (nuevaCat === null) return;

  let categoriaId = Number(nuevaCat);
  let categoriaNombre = "(Sin categoría)";
  if (categoriaId && cats.length) {
    const found = cats.find((c) => c.id === categoriaId);
    if (found) categoriaNombre = found.nombre;
    else {
      categoriaId = null;
      categoriaNombre = "(Sin categoría)";
    }
  } else if (!categoriaId) {
    categoriaId = null;
  }

  prod.nombre = nuevoNombre.trim() || prod.nombre;
  prod.precio = nuevoPrecio;
  prod.categoriaId = categoriaId;
  prod.categoriaNombre = categoriaNombre;

  await reqToPromise(prodStore.put(prod));
  await tx.complete?.();
  await renderTablaProductos();
}

/*  Utilidad mínima para escapar   */
function escapeHTML(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
