import type { PDFDocumentProxy } from 'pdfjs-dist'

const PRINT_LOAD_TIMEOUT_MS = 30_000
const PRINT_CLEANUP_FALLBACK_MS = 60_000

type PdfExportableDocument = Pick<
  PDFDocumentProxy,
  'getData' | 'saveDocument' | 'annotationStorage'
>

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  const cleaned = base64.replace(/\s/g, '')
  if (!cleaned) {
    return null
  }
  try {
    const binary = window.atob(cleaned)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

function hasAnnotationEdits(doc: PdfExportableDocument): boolean {
  const storage = doc.annotationStorage
  if (!storage) {
    return false
  }
  return (storage.size ?? 0) > 0 || (storage.serializable?.map?.size ?? 0) > 0
}

/** Print and Save wait until the selected PDF document (including any retained form draft) is ready. */
export function canExportPdfDocument({
  pdfReady,
  pdfError
}: {
  pdfReady: boolean
  pdfError: string | null
}): boolean {
  return pdfReady && pdfError === null
}

/** Reads the currently visible PDF bytes, serializing live AcroForm edits via `saveDocument()`
 *  without resetting annotationStorage or clearing the editor tab's dirty state. */
export async function getPdfDocumentBytes(
  doc: PdfExportableDocument | null,
  base64Content = ''
): Promise<Uint8Array | null> {
  if (doc) {
    return hasAnnotationEdits(doc) ? await doc.saveDocument() : await doc.getData()
  }
  return decodeBase64ToBytes(base64Content)
}

/** Triggers a browser download of the PDF bytes under `filename`. */
export function savePdfBytes(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([bytes.slice()], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`
  link.style.display = 'none'
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1_000)
  }
}

/** Prints a PDF directly via a hidden same-origin blob iframe so only the PDF prints, not IDE chrome. */
export function printPdfBytes(bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([bytes.slice()], { type: 'application/pdf' })
    const url = URL.createObjectURL(blob)
    const iframe = document.createElement('iframe')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.style.position = 'fixed'
    iframe.style.right = '0'
    iframe.style.bottom = '0'
    iframe.style.width = '0'
    iframe.style.height = '0'
    iframe.style.border = '0'
    iframe.style.visibility = 'hidden'

    let cleaned = false
    let settled = false
    let loadTimer: ReturnType<typeof setTimeout> | null = null
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null

    const clearTimers = (): void => {
      if (loadTimer !== null) {
        clearTimeout(loadTimer)
        loadTimer = null
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer)
        fallbackTimer = null
      }
    }

    const cleanup = (): void => {
      if (cleaned) {
        return
      }
      cleaned = true
      clearTimers()
      iframe.remove()
      URL.revokeObjectURL(url)
    }

    const fail = (error: unknown): void => {
      cleanup()
      if (!settled) {
        settled = true
        reject(error)
      }
    }

    loadTimer = setTimeout(() => {
      fail(new Error('Timed out loading PDF for printing'))
    }, PRINT_LOAD_TIMEOUT_MS)

    iframe.onload = () => {
      if (loadTimer !== null) {
        clearTimeout(loadTimer)
        loadTimer = null
      }
      const frameWindow = iframe.contentWindow
      if (!frameWindow) {
        fail(new Error('PDF print frame unavailable'))
        return
      }
      frameWindow.addEventListener('afterprint', cleanup, { once: true })
      fallbackTimer = setTimeout(cleanup, PRINT_CLEANUP_FALLBACK_MS)
      try {
        frameWindow.focus()
        frameWindow.print()
        if (!settled) {
          settled = true
          resolve()
        }
      } catch (error) {
        fail(error)
      }
    }

    iframe.onerror = () => {
      fail(new Error('Failed to load PDF for printing'))
    }

    iframe.src = url
    document.body.appendChild(iframe)
  })
}

/** Runs an async task while flipping a boolean busy state without try/finally inside a component. */
export async function runBusyAction(
  setBusy: (busy: boolean) => void,
  action: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await action()
  } finally {
    setBusy(false)
  }
}
