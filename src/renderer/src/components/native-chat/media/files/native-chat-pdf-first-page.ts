import * as pdfjsLib from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { buildPdfJsDocumentOptions } from '@/components/editor/pdf/pdf-js-document-options'

if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl
}

/** The first page as a PNG data URL, `width` CSS pixels wide at the screen's density. */
export async function renderPdfFirstPage(bytes: Uint8Array, width: number): Promise<string> {
  const task = pdfjsLib.getDocument(buildPdfJsDocumentOptions({ data: bytes }, document.baseURI))
  try {
    const page = await (await task.promise).getPage(1)
    const scale = (width * window.devicePixelRatio) / page.getViewport({ scale: 1 }).width
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport }).promise
    return canvas.toDataURL('image/png')
  } finally {
    await task.destroy()
  }
}
