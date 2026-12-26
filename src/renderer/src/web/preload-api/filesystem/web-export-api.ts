import type { PreloadApi } from '../../../../../preload/api-types'
import { pdfExportFailure } from '../../../../../shared/document-preview/pdf-export-failure-copy'

// As on desktop: an image that never answers must not keep the export waiting forever.
const LOAD_TIMEOUT_MS = 60_000

function whenLoaded(frame: HTMLIFrameElement): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), LOAD_TIMEOUT_MS)
    frame.addEventListener(
      'load',
      () => {
        clearTimeout(timer)
        // Chrome holds back a print() made during the load event, until after the tab title is reset.
        setTimeout(() => resolve(true))
      },
      { once: true }
    )
  })
}

export function createWebExportApi(): PreloadApi['export'] {
  return {
    // A web page can't write a PDF, but the browser's print dialog can save one.
    htmlToPdf: async ({ html, title }) => {
      const frame = document.createElement('iframe')
      // No allow-scripts: the document comes from a workspace file.
      frame.sandbox.add('allow-same-origin', 'allow-modals')
      frame.style.cssText = 'position:fixed;width:0;height:0;border:0'
      frame.srcdoc = html
      const loaded = whenLoaded(frame)
      document.body.append(frame)
      const page = (await loaded) ? frame.contentWindow : null
      if (!page) {
        frame.remove()
        return pdfExportFailure('timedOut')
      }
      page.addEventListener('afterprint', () => frame.remove(), { once: true })
      const tabTitle = document.title
      try {
        // Chrome suggests the tab's title as the file name.
        document.title = title
        page.print()
      } finally {
        document.title = tabTitle
      }
      // The dialog doesn't tell the page whether or where the file was saved.
      return { success: false, cancelled: true }
    }
  }
}
