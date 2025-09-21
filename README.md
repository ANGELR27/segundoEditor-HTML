# Mini Editor + Consola (Frontend-only)

Aplicación web mínima tipo "editor + terminal" con tema oscuro/negro para crear, editar y ejecutar proyectos front‑end sencillos (.html, .css, .js) completamente en el navegador.

## Características

- Editor con autocompletado básico (Monaco Editor vía CDN) para HTML/CSS/JS.
- Árbol de archivos en memoria: crear, subir, renombrar y eliminar.
- Restricciones de archivos: solo `.html`, `.css`, `.js` y tamaño máximo por archivo de 500 KB.
- Pestañas simples de archivos abiertos; doble clic en el árbol abre en el editor.
- Botón Run: renderiza el proyecto en un iframe sandbox (`allow-scripts`).
- Consola inferior captura `console.log`, `console.warn`, `console.error` y errores de runtime vía `postMessage`.
- Vista Editor/Preview con separadores sutiles (1–2px) y tema oscuro.
- Seguridad: bloquea `window.top` y popups (`window.open`).

## Estructura

- `index.html`: monta la UI y trae Monaco por CDN.
- `app.css`: estilos (tema negro) y layout con 3 áreas: panel lateral (file tree), editor/preview y consola.
- `app.js`: lógica principal (sistema de archivos en memoria, editor, ejecución en iframe y consola).

## Cómo ejecutar

Es recomendable abrir `index.html` mediante un servidor local estático (por políticas de los navegadores con iframes y workers):

- Con Node.js:
  - `npx http-server -p 5173`
  - Abre en el navegador: `http://localhost:5173/`

- Con Python 3:
  - `python -m http.server 5173`
  - Abre en el navegador: `http://localhost:5173/`

También puedes usar cualquier otro servidor estático equivalente.

## Uso rápido

1. Abre la app en el navegador.
2. Crea archivos con el botón `Nuevo` o sube `.html/.css/.js` con `Subir` (máximo 500 KB por archivo). Cualquier otra extensión será rechazada.
3. Doble clic en un archivo del árbol para abrirlo en una pestaña.
4. Selecciona el archivo de entrada HTML en el desplegable y pulsa `Run` para ver la salida.
5. Alterna entre `Editor` y `Preview` con los botones de la barra de pestañas.
6. Revisa logs y errores en el panel `Consola` inferior.

## Notas

- No hay backend ni persistencia garantizada (los archivos viven en memoria durante la sesión).
- El HTML de entrada puede ser un documento completo o un fragmento; el sistema inyectará `<style>` y `<script>` de los archivos del proyecto y un puente de consola.
- La consola no ejecuta comandos, solo muestra la salida (puedes ampliar esta parte si lo deseas).
