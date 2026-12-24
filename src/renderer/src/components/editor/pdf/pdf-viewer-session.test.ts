// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import * as pdfjs from 'pdfjs-dist'
import { pdfViewPositionCache } from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { createPdfViewerSession } from './pdf-viewer-session'
import { isPdfPageRequestReady } from './pdf-page-request'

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
    constructor() {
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

async function setup(numPages = 20, seedPosition = true) {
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
  Object.defineProperties(container, { clientHeight: { value: 600 }, clientWidth: { value: 800 } })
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
    onWheelZoom: () => {}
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

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

it('restores and records after a cancelled or failed pending jump', async () => {
  for (const kind of ['missing', 'failure-before-loaded', 'failure-after-loaded']) {
    const { session, viewer, requests, request } = await setup()
    request(14)
    session.eventBus.dispatch('pagesinit', {})
    if (kind !== 'failure-before-loaded') {
      session.eventBus.dispatch('pagesloaded', {})
    }
    if (kind === 'missing') {
      beginLinkOpenRequest()
    } else {
      requests[0].reject()
    }
    await settle()
    if (kind === 'failure-before-loaded') {
      session.eventBus.dispatch('pagesloaded', {})
    }
    expect(viewer.destinations).toEqual([3])
    expect(requests[1].page).toBe(3)
    requests[1].resolve()
    await settle()
    expect(viewer.destinations).toEqual([3, 3])
    session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 4, top: 55, left: 0 } })
    session.dispose()
    expect(pdfViewPositionCache.get('synthetic-pdf')).toEqual({ pageNumber: 4, top: 55, left: 0 })
  }
})

it('waits for the requested reload and clamps against the replacement document', async () => {
  for (const replacementPages of [20, 5]) {
    const outgoing = await setup(5)
    outgoing.session.eventBus.dispatch('pagesinit', {})
    const canApply = beginLinkOpenRequest()
    const target = { fileId: 'file', viewStateId: 'view', page: 14, reloadNonce: 1, canApply }
    expect(isPdfPageRequestReady(target, 0)).toBe(false)
    expect(outgoing.requests).toHaveLength(0)
    outgoing.session.dispose()
    const incoming = await setup(replacementPages)
    expect(isPdfPageRequestReady(target, 1)).toBe(true)
    incoming.session.requestPage(target, () => {})
    incoming.session.eventBus.dispatch('pagesinit', {})
    const expected = replacementPages === 20 ? 14 : 5
    expect(incoming.requests[0].page).toBe(expected)
    incoming.requests[0].resolve()
    await settle()
    expect(incoming.viewer.destinations).toEqual([expected])
    incoming.session.dispose()
  }
})

it('ignores stale completions and restores only the latest requested page', async () => {
  const { session, viewer, requests, request } = await setup()
  request(14)
  session.eventBus.dispatch('pagesinit', {})
  session.eventBus.dispatch('pagesloaded', {})
  request(2)
  requests[0].resolve()
  await settle()
  expect(viewer.destinations).toEqual([3])
  requests.at(-1)?.resolve()
  await settle()
  expect(viewer.destinations).toEqual([3, 2])
  session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 2, top: 5, left: 0 } })
  session.dispose()
  expect(pdfViewPositionCache.get('synthetic-pdf')).toEqual({ pageNumber: 2, top: 5, left: 0 })
  const reopened = await setup(20, false)
  reopened.session.eventBus.dispatch('pagesinit', {})
  reopened.session.eventBus.dispatch('pagesloaded', {})
  expect(reopened.requests[0].page).toBe(2)
  reopened.requests[0].resolve()
  await settle()
  expect(reopened.viewer.destinations).toEqual([2, 2])
  reopened.session.dispose()
})

it('does not let a late restore overwrite user input or a disposed session', async () => {
  for (const dispose of [false, true]) {
    const { session, viewer, requests, request, container } = await setup()
    request(14)
    session.eventBus.dispatch('pagesinit', {})
    session.eventBus.dispatch('pagesloaded', {})
    beginLinkOpenRequest()
    expect(viewer.destinations).toEqual([3])
    if (dispose) {
      session.dispose()
    } else {
      container.dispatchEvent(new Event('wheel'))
    }
    requests[1].resolve()
    await settle()
    expect(viewer.destinations).toEqual([3])
    if (!dispose) {
      session.eventBus.dispatch('updateviewarea', { location: { pageNumber: 6, top: 10, left: 0 } })
      session.dispose()
      expect(pdfViewPositionCache.get('synthetic-pdf')).toEqual({ pageNumber: 6, top: 10, left: 0 })
    }
  }
})
