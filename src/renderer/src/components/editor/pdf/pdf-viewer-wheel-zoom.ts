import type { PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import {
  zoomPdfViewerWithWheel,
  type PdfScalePreference
} from '@/lib/editor/view-state/pdf-scale-preference'

export function attachPdfWheelZoom(
  container: HTMLDivElement,
  viewer: InstanceType<typeof PDFViewer>,
  scaleBounds: { min: number; max: number },
  onWheelZoom: (scale: PdfScalePreference) => void,
  signal: AbortSignal
): void {
  // Chromium reports trackpad pinch as ctrl-wheel.
  container.addEventListener(
    'wheel',
    (event) => {
      const preference = zoomPdfViewerWithWheel(viewer, event, scaleBounds, () => {
        const page = viewer.getPageView(viewer.currentPageNumber - 1)
        return page ? (container.clientWidth / page.width) * page.scale : null
      })
      if (preference !== null) {
        onWheelZoom(preference)
      }
    },
    { passive: false, signal }
  )
}
