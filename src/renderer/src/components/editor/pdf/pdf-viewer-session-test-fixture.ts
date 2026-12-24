// @vitest-environment happy-dom
import { afterEach, vi } from 'vitest'
import * as pdfjs from 'pdfjs-dist'
import { pdfViewPositionCache } from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { createPdfViewerSession } from './pdf-viewer-session'

vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => ({
  EventBus: class {
    listeners = new Map<string, Set<(value: object) => void>>()
    on(name: string, fn: (value: object) => void) {
      if (!this.listeners.has(name)) {
        this.listeners.set(name, new Set())
      }
      this.listeners.get(name)?.add(fn)
    }
    off(name: string, fn: (value: object) => void) {
      this.listeners.get(name)?.delete(fn)
    }
    dispatch(name: string, value: object) {
      for (const fn of this.listeners.get(name) ?? []) {
        fn(value)
      }
    }
  },
  PDFLinkService: class {
    setViewer() {}
    setDocument() {}
    goToDestination(_destination: string) {
      return Promise.resolve()
    }
    goToPage(_page: number | string) {}
    executeNamedAction(_action: string) {}
  },
  PDFFindController: class {
    setDocument() {}
  }
}))

const boundaries = vi.hoisted(() => {
  type PageView = {
    pdfPage: pdfjs.PDFPageProxy | null
    setPdfPage: (page: pdfjs.PDFPageProxy) => void
  }
  const viewers: SyntheticViewer[] = []
  class SyntheticViewer {
    pagesCount = 20
    currentScale = 1
    currentScaleValue = ''
    currentPageNumber = 1
    destinations: number[] = []
    views = new Map<number, PageView>()
    linkService: { goToDestination: (destination: string) => Promise<void> }
    constructor(options: {
      linkService: { goToDestination: (destination: string) => Promise<void> }
    }) {
      this.linkService = options.linkService
      viewers.push(this)
    }
    setDocument(doc: pdfjs.PDFDocumentProxy | null) {
      if (doc) {
        this.pagesCount = doc.numPages
      }
    }
    scrollPageIntoView(destination: { pageNumber: number }) {
      this.destinations.push(destination.pageNumber)
    }
    getPageView(index: number): PageView {
      let view = this.views.get(index)
      if (!view) {
        view = {
          pdfPage: null,
          setPdfPage(page) {
            this.pdfPage = page
          }
        }
        this.views.set(index, view)
      }
      return view
    }
    update() {}
  }
  return { viewers, SyntheticViewer }
})

vi.mock('./pdf-viewer-hidden-canvases', () => ({
  CanvasTrackingPdfViewer: boundaries.SyntheticViewer,
  attachPdfViewerViewportLifecycle: () => ({ rememberVisibleScroll() {}, dispose() {} })
}))

function syntheticPdf(pageCount: number): Uint8Array {
  const pages = Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pageCount} /Kids [${pages}] >>`,
    ...Array.from(
      { length: pageCount },
      () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'
    )
  ]
  let source = '%PDF-1.4\n'
  const offsets = [0]
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length)
    source += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xrefOffset = source.length
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets.slice(1)) {
    source += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return new TextEncoder().encode(source)
}

const tasks: pdfjs.PDFDocumentLoadingTask[] = []
afterEach(async () => {
  await Promise.all(tasks.splice(0).map((task) => task.destroy()))
  boundaries.viewers.length = 0
  vi.restoreAllMocks()
})

export async function setup(numPages = 20, seedPosition = true, onUserNavigation?: () => void) {
  const task = pdfjs.getDocument({ data: syntheticPdf(numPages) })
  tasks.push(task)
  const doc = await task.promise
  const realPage = await doc.getPage(1)
  const requests: { page: number; resolve: () => void; reject: () => void }[] = []
  vi.spyOn(doc, 'getPage').mockImplementation(
    (page) =>
      new Promise<pdfjs.PDFPageProxy>((resolve, reject) => {
        requests.push({
          page,
          resolve: () => resolve(realPage),
          reject: () => reject(new Error('synthetic failure'))
        })
      })
  )
  const container = document.createElement('div')
  Object.defineProperties(container, {
    clientHeight: { value: 600, configurable: true },
    clientWidth: { value: 800 }
  })
  if (seedPosition) {
    pdfViewPositionCache.set('synthetic-pdf', { pageNumber: 3, top: 40, left: 0 })
  }
  const session = createPdfViewerSession({
    container,
    viewerDiv: document.createElement('div'),
    doc,
    scrollCacheKey: 'synthetic-pdf',
    formsEditable: false,
    getScalePreference: () => 'page-width',
    scaleBounds: { min: 0.25, max: 5 },
    onScaleChanging: () => {},
    onWheelZoom: () => {},
    onUserNavigation
  })
  const viewer = boundaries.viewers.at(-1)
  if (!viewer) {
    throw new Error('Expected synthetic viewer')
  }
  const request = (page: number) => {
    const canApply = beginLinkOpenRequest()
    session.requestPage({ fileId: 'file', viewStateId: 'view', page, canApply }, () => {})
  }
  return { session, viewer, requests, request, container }
}

export async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}
