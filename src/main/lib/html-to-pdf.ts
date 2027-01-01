import { app, BrowserWindow } from 'electron'
import { writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export class ExportTimeoutError extends Error {
  constructor(message = 'Export timed out') {
    super(message)
    this.name = 'ExportTimeoutError'
  }
}

const EXPORT_TIMEOUT_MS = 60_000

// Printing captures the current paint; wait for remote images and image-backed diagrams to load.
const WAIT_FOR_IMAGES_SCRIPT = `
new Promise((resolve) => {
  const imgs = Array.from(document.images || [])
  if (imgs.length === 0) { resolve(); return }
  let remaining = imgs.length
  const done = () => { remaining -= 1; if (remaining <= 0) resolve() }
  imgs.forEach((img) => {
    if (img.complete) { done(); return }
    img.addEventListener('load', done, { once: true })
    img.addEventListener('error', done, { once: true })
  })
})
`

const A4_WIDTH_IN = 8.27
const A4_HEIGHT_IN = 11.69
const PAGE_MARGIN_IN = 0.75
const PDF_MAX_PAGE_HEIGHT_IN = 200
// One is enough for a plain grid; nested tables and column spans need more.
const MAX_TABLE_FIT_ROUNDS = 5

// Printing shrinks an overflowing document only so far, then drops what is still past the page edge.
const FIT_WIDE_TABLES_SCRIPT = `
(() => {
  const tables = Array.from(document.querySelectorAll('table')).filter(
    (table) => !table.parentElement.closest('table')
  )
  if (tables.length === 0) return
  document.body.style.width = '${A4_WIDTH_IN - 2 * PAGE_MARGIN_IN}in'
  const wide = tables
    .map((table) => {
      let container = table.parentElement
      // An inline parent such as <sub> has no width of its own.
      while (getComputedStyle(container).display === 'inline') container = container.parentElement
      const { paddingLeft, paddingRight } = getComputedStyle(container)
      const room = container.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      const borders = (table.rows[0]?.cells.length ?? 0) + 1
      return { table, room, borders, width: table.getBoundingClientRect().width, zoom: 1 }
    })
    .filter(({ room, width }) => width > room + 1)
  wide.forEach(({ table, width }) => {
    table.style.width = width + 'px'
  })
  // Borders print at least one CSS pixel wide but can be thinner on a dense screen, so measure at density 1.
  const density = window.devicePixelRatio
  if (wide.length > 0) document.documentElement.style.zoom = String(1 / density)
  let tooWide = wide
  for (let round = 0; round < ${MAX_TABLE_FIT_ROUNDS} && tooWide.length > 0; round += 1) {
    tooWide.forEach((entry) => {
      // Only what is between the borders shrinks. Two pixels of slack keep the outer border on the page.
      const target = Math.max(1, entry.room - 2 - entry.borders)
      entry.zoom *= target / Math.max(target, entry.width - entry.borders)
      entry.table.style.zoom = String(entry.zoom)
    })
    tooWide.forEach((entry) => {
      entry.width = entry.table.getBoundingClientRect().width * density
    })
    tooWide = tooWide.filter(({ room, width }) => width > room - 1)
  }
  wide.forEach(({ table, zoom }) => {
    // Zoom scales the margin too; this keeps the 1em gap that EXPORT_CSS gives every table.
    table.style.marginBottom = 1 / zoom + 'em'
  })
  document.documentElement.style.zoom = ''
  document.body.style.width = ''
})()
`

// Shrinking a diagram taller than A4 makes its labels unreadable and splitting it cuts through nodes, so its page grows instead.
const SIZE_PAGES_FOR_TALL_DIAGRAMS_SCRIPT = `
(() => {
  const diagrams = Array.from(document.querySelectorAll('.mermaid-block > svg.pele'))
  if (diagrams.length === 0) return
  const isHeading = (el) =>
    /^H[1-6]$/.test(el.tagName) ||
    (el.tagName === 'DIV' && el.childElementCount === 1 && isHeading(el.firstElementChild))
  const withHeadings = (svg) => {
    let block = svg.parentElement
    while (block.parentElement.tagName === 'DIV' && block.parentElement.childElementCount === 1) {
      block = block.parentElement
    }
    const group = [block]
    while (group[0].previousElementSibling && isHeading(group[0].previousElementSibling)) {
      group.unshift(group[0].previousElementSibling)
    }
    return group
  }
  const heightOf = (group) =>
    group.at(-1).getBoundingClientRect().bottom - group[0].getBoundingClientRect().top
  document.body.style.width = '${A4_WIDTH_IN - 2 * PAGE_MARGIN_IN}in'
  const pages = diagrams
    .map(withHeadings)
    .filter((group) => heightOf(group) > ${(A4_HEIGHT_IN - 2 * PAGE_MARGIN_IN) * 96})
    // Past the PDF page limit the diagram still splits, which would leave its heading alone on a huge page.
    .map((group) => heightOf(group) > ${(PDF_MAX_PAGE_HEIGHT_IN - 2 * PAGE_MARGIN_IN) * 96} ? group.slice(-1) : group)
    .map((group) => {
      const page = document.createElement('div')
      page.style.display = 'flow-root'
      group[0].before(page)
      page.append(...group)
      // The forced break keeps the top margin of ancestors this page starts, which its height does not include.
      for (let start = page; !start.previousElementSibling && start !== document.body; ) {
        start = start.parentElement
        start.style.marginTop = '0'
      }
      return page
    })
  const heights = pages.map((page) => page.getBoundingClientRect().height)
  document.body.style.width = ''
  const style = document.createElement('style')
  style.textContent = heights
    .map((height, index) => {
      const pageHeight = Math.min((Math.ceil(height) + 1) / 96 + ${2 * PAGE_MARGIN_IN}, ${PDF_MAX_PAGE_HEIGHT_IN})
      return '@page tall-diagram-' + index + ' { size: ${A4_WIDTH_IN}in ' + pageHeight + 'in }'
    })
    .join(' ')
  document.head.append(style)
  pages.forEach((page, index) => page.style.setProperty('page', 'tall-diagram-' + index))
})()
`

export async function htmlToPdf(html: string, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted()
  const tempDir = app.getPath('temp')
  const tempPath = path.join(tempDir, `orca-export-${randomUUID()}.html`)

  // Exclusive creation prevents writing through pre-seated symlinks; EEXIST paths belong to someone else.
  try {
    await writeFile(tempPath, html, {
      encoding: 'utf-8',
      flag: 'wx',
      ...(signal ? { signal } : {})
    })
  } catch (error) {
    if (isAlreadyExists(error)) {
      throw error
    }
    await removeOwnTempDocument(tempPath)
    throw error
  }

  try {
    signal?.throwIfAborted()
    const win = new BrowserWindow({
      show: false,
      paintWhenInitiallyHidden: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Image readiness probes and exported scripts/SVGs need JavaScript within the sandboxed, isolated renderer.
        javascript: true
      }
    })
    // The exported document must not open windows or navigate; loadFile does not fire these events.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('will-redirect', (event) => event.preventDefault())

    let timer: NodeJS.Timeout | undefined
    let removeAbortListener: (() => void) | undefined
    let removeLoadListeners: (() => void) | undefined

    try {
      const abortPromise = new Promise<never>((_resolve, reject) => {
        if (!signal) {
          return
        }
        const abort = (): void => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        removeAbortListener = () => signal.removeEventListener('abort', abort)
        if (signal.aborted) {
          abort()
        }
      })
      // Bound loading too: a non-yielding document script never fires load completion or failure.
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ExportTimeoutError()), EXPORT_TIMEOUT_MS)
      })

      const loadAndPrint = (async (): Promise<Buffer> => {
        signal?.throwIfAborted()
        const loadPromise = new Promise<void>((resolve, reject) => {
          const finish = (): void => resolve()
          const fail = (
            _event: Electron.Event,
            errorCode: number,
            errorDescription: string
          ): void => {
            reject(new Error(`Failed to load export document: ${errorDescription} (${errorCode})`))
          }
          win.webContents.once('did-finish-load', finish)
          win.webContents.once('did-fail-load', fail)
          removeLoadListeners = () => {
            win.webContents.removeListener('did-finish-load', finish)
            win.webContents.removeListener('did-fail-load', fail)
          }
        })

        await Promise.all([win.loadFile(tempPath), loadPromise])
        signal?.throwIfAborted()
        await win.webContents.mainFrame.executeJavaScript(WAIT_FOR_IMAGES_SCRIPT, true)
        signal?.throwIfAborted()
        // Runs first: a scaled table changes the heights the diagram pages are measured from.
        await win.webContents.mainFrame.executeJavaScript(FIT_WIDE_TABLES_SCRIPT, true)
        signal?.throwIfAborted()
        await win.webContents.mainFrame.executeJavaScript(SIZE_PAGES_FOR_TALL_DIAGRAMS_SCRIPT, true)
        signal?.throwIfAborted()
        return win.webContents.printToPDF({
          printBackground: true,
          pageSize: 'A4',
          preferCSSPageSize: true,
          margins: {
            top: PAGE_MARGIN_IN,
            bottom: PAGE_MARGIN_IN,
            left: PAGE_MARGIN_IN,
            right: PAGE_MARGIN_IN
          }
        })
      })()

      return await Promise.race([loadAndPrint, timeoutPromise, abortPromise])
    } finally {
      removeAbortListener?.()
      removeLoadListeners?.()
      if (timer) {
        clearTimeout(timer)
      }
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }
  } finally {
    await removeOwnTempDocument(tempPath)
  }
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

// unlink removes the entry without following a symlink swapped in by another process.
async function removeOwnTempDocument(tempPath: string): Promise<void> {
  try {
    await unlink(tempPath)
  } catch {
    // Best-effort temp cleanup must not turn successful export into failure.
  }
}
