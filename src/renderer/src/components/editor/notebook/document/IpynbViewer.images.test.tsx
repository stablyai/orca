// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import IpynbViewer from './IpynbViewer'
import { readLocalImagePreview } from '../../document-images/local-image-src-reader'
import { resetLocalImageCacheState } from '../../document-images/local-image-src-cache'
import { sameIpynbAttachments } from '../cells/ipynb-markdown-attachments'
import { useAppStore } from '@/store/index'

vi.hoisted(() => {
  // The kernel store subscribes to kernel frames when the viewer's module graph loads.
  Object.assign(window, { api: { notebook: { onKernelFrame: () => () => {} } } })
})
vi.mock('../../document-images/local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

beforeEach(() => {
  // happy-dom's default IntersectionObserver never fires callbacks for 0x0 elements.
  vi.stubGlobal('IntersectionObserver', undefined)
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ openFiles: [] })
  resetLocalImageCacheState()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const NOTEBOOK_PATH = '/project/notebooks/images.ipynb'

async function renderNotebook(
  cells: unknown[],
  tab: { worktreeId?: string; runtimeEnvironmentId?: string } = {}
): Promise<HTMLImageElement[]> {
  const worktreeId = tab.worktreeId ?? 'wt'
  useAppStore.setState({
    openFiles: [
      {
        id: NOTEBOOK_PATH,
        filePath: NOTEBOOK_PATH,
        relativePath: 'notebooks/images.ipynb',
        worktreeId,
        language: 'json',
        isDirty: false,
        mode: 'edit',
        runtimeEnvironmentId: tab.runtimeEnvironmentId
      }
    ]
  })
  const { container } = render(
    <TooltipProvider>
      <IpynbViewer
        content={JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells })}
        fileId={NOTEBOOK_PATH}
        filePath={NOTEBOOK_PATH}
        worktreeId={worktreeId}
        scrollCacheKey="notebook"
        onContentChange={() => {}}
        onDirtyStateHint={() => {}}
        onSave={() => Promise.resolve(true)}
      />
    </TooltipProvider>
  )
  await act(async () => {})
  return [...container.querySelectorAll('img')]
}

it('loads relative markdown and HTML images from beside the notebook', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'iVBORw0KGgo=',
    isBinary: true,
    mimeType: 'image/png'
  })
  const images = await renderNotebook([
    { id: 'a', cell_type: 'markdown', metadata: {}, source: '![info](../assets/info.png)' },
    { id: 'b', cell_type: 'markdown', metadata: {}, source: '<img src="../assets/stop.png">' }
  ])

  const readPaths = vi.mocked(readLocalImagePreview).mock.calls.map(([path]) => path)
  expect(readPaths.sort()).toEqual(['/project/assets/info.png', '/project/assets/stop.png'])
  expect(images.map((image) => image.getAttribute('src')?.startsWith('blob:'))).toEqual([
    true,
    true
  ])
})

it('shows a markdown cell attachment from that cell only', async () => {
  const images = await renderNotebook([
    {
      id: 'a',
      cell_type: 'markdown',
      metadata: {},
      source: '![pasted](attachment:pic.png)',
      attachments: { 'pic.png': { 'image/png': 'iVBORw0KGgo=\n' } }
    },
    { id: 'b', cell_type: 'markdown', metadata: {}, source: '![other](attachment:pic.png)' }
  ])

  expect(images.map((image) => image.getAttribute('src'))).toEqual([
    'data:image/png;base64,iVBORw0KGgo=',
    null
  ])
  expect(readLocalImagePreview).not.toHaveBeenCalled()
})

it('reads a folder workspace image through its derived root, not a bare client read', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'iVBORw0KGgo=',
    isBinary: true,
    mimeType: 'image/png'
  })
  await renderNotebook([{ cell_type: 'markdown', metadata: {}, source: '![a](../a.png)' }], {
    worktreeId: 'folder:abc'
  })

  const [[path, , runtimeContext]] = vi.mocked(readLocalImagePreview).mock.calls
  expect(path).toBe('/project/a.png')
  expect(runtimeContext).toMatchObject({ worktreeId: 'folder:abc', worktreePath: '/project' })
})

it('keeps https images and attachments in a runtime-owned folder workspace notebook', async () => {
  const svg = btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')
  const images = await renderNotebook(
    [
      {
        cell_type: 'markdown',
        metadata: {},
        source: '![web](https://example.com/x.png) ![svg](attachment:d.svg)',
        attachments: { 'd.svg': { 'image/svg+xml': svg } }
      }
    ],
    { worktreeId: 'folder:abc', runtimeEnvironmentId: 'env-1' }
  )

  expect(images.map((image) => image.getAttribute('src'))).toEqual([
    'https://example.com/x.png',
    `data:image/svg+xml;base64,${svg}`
  ])
  expect(images.some((image) => image.hasAttribute('node'))).toBe(false)
})

it('keeps https images when the notebook owner cannot be resolved', async () => {
  const images = await renderNotebook(
    [
      {
        cell_type: 'markdown',
        metadata: {},
        source: '![web](https://example.com/x.png) ![a](a.png)'
      }
    ],
    { worktreeId: '', runtimeEnvironmentId: 'env-1' }
  )

  expect(images.map((image) => image.getAttribute('src'))).toEqual([
    'https://example.com/x.png',
    null
  ])
  expect(readLocalImagePreview).not.toHaveBeenCalled()
})

it('falls back to a subsequent valid attachment image/* entry and ignores non-string payloads', async () => {
  const images = await renderNotebook([
    {
      id: 'a',
      cell_type: 'markdown',
      metadata: {},
      source: '![fallback](attachment:pic.png)',
      attachments: {
        'pic.png': {
          'image/png': '',
          'image/gif': { nested: { object: true } },
          'image/webp': ['UklG', 1],
          'image/jpeg': ['/9j/', '4AAQ=']
        }
      }
    }
  ])

  expect(images.map((image) => image.getAttribute('src'))).toEqual([
    'data:image/jpeg;base64,/9j/4AAQ='
  ])
})

it('treats reordered attachment MIME keys as a change in sameIpynbAttachments', () => {
  const first = { 'pic.png': { 'image/png': 'aaa=', 'image/jpeg': 'bbb=' } }
  const reordered = { 'pic.png': { 'image/jpeg': 'bbb=', 'image/png': 'aaa=' } }
  const identical = { 'pic.png': { 'image/png': 'aaa=', 'image/jpeg': 'bbb=' } }

  expect(sameIpynbAttachments(first, identical)).toBe(true)
  expect(sameIpynbAttachments(first, reordered)).toBe(false)
})

type StubIntersectionEntry = { target: Element; isIntersecting: boolean }

function stubIntersectionObserver(): {
  observed: Element[]
  report: (entries: StubIntersectionEntry[]) => Promise<void>
} {
  const observed: Element[] = []
  const callbacks: ((entries: StubIntersectionEntry[]) => void)[] = []
  class StubIntersectionObserver {
    constructor(callback: (entries: StubIntersectionEntry[]) => void) {
      callbacks.push(callback)
    }
    observe(target: Element): void {
      observed.push(target)
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('IntersectionObserver', StubIntersectionObserver)
  return {
    observed,
    report: (entries) =>
      act(async () => {
        for (const callback of callbacks) {
          callback(entries)
        }
      })
  }
}

function stubClientRects(element: Element, count: number): void {
  vi.spyOn(element, 'getClientRects').mockImplementation(() => {
    const rects = document.createElement('div').getClientRects()
    Object.defineProperty(rects, 'length', { value: count })
    return rects
  })
}

it('defers offscreen notebook local image loads until they intersect the viewport', async () => {
  const io = stubIntersectionObserver()
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'iVBORw0KGgo=',
    isBinary: true,
    mimeType: 'image/png'
  })
  const images = await renderNotebook([
    { id: 'a', cell_type: 'markdown', metadata: {}, source: '![a](../assets/a.png)' },
    { id: 'b', cell_type: 'markdown', metadata: {}, source: '![b](../assets/b.png)' }
  ])

  expect(io.observed).toHaveLength(2)
  expect(readLocalImagePreview).not.toHaveBeenCalled()
  expect(images.map((image) => image.getAttribute('src'))).toEqual([null, null])

  await io.report([{ target: io.observed[0], isIntersecting: true }])

  expect(readLocalImagePreview).toHaveBeenCalledTimes(1)
  expect(vi.mocked(readLocalImagePreview).mock.calls[0]?.[0]).toBe('/project/assets/a.png')
  expect(images[0]?.getAttribute('src')?.startsWith('blob:')).toBe(true)
  expect(images[1]?.getAttribute('src')).toBeNull()
})

it('unloads a notebook image scrolled offscreen but keeps it while its pane is hidden', async () => {
  const io = stubIntersectionObserver()
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'iVBORw0KGgo=',
    isBinary: true,
    mimeType: 'image/png'
  })
  const [image] = await renderNotebook([
    { id: 'a', cell_type: 'markdown', metadata: {}, source: '![a](../assets/a.png)' }
  ])
  const target = io.observed[0]
  await io.report([{ target, isIntersecting: true }])
  expect(image?.getAttribute('src')?.startsWith('blob:')).toBe(true)

  // A display:none pane has no layout box, so its "offscreen" report must not collapse the image.
  stubClientRects(target, 0)
  await io.report([{ target, isIntersecting: false }])
  expect(image?.getAttribute('src')?.startsWith('blob:')).toBe(true)

  stubClientRects(target, 1)
  await io.report([{ target, isIntersecting: false }])
  expect(image?.getAttribute('src')).toBeNull()
})

it('holds the box of an unloaded notebook image until its source loads again', async () => {
  const io = stubIntersectionObserver()
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'iVBORw0KGgo=',
    isBinary: true,
    mimeType: 'image/png'
  })
  const [image] = await renderNotebook([
    { id: 'a', cell_type: 'markdown', metadata: {}, source: '![a](../assets/a.png)' }
  ])
  if (!image) {
    throw new Error('expected the notebook image to render')
  }
  const target = io.observed[0]
  await io.report([{ target, isIntersecting: true }])
  stubClientRects(target, 1)
  vi.spyOn(image, 'complete', 'get').mockReturnValue(true)
  vi.spyOn(image, 'offsetWidth', 'get').mockReturnValue(320)
  vi.spyOn(image, 'offsetHeight', 'get').mockReturnValue(200)

  await io.report([{ target, isIntersecting: false }])
  expect(image.getAttribute('src')).toBeNull()
  expect(image.style.width).toBe('320px')
  expect(image.style.aspectRatio).toBe('320 / 200')
  expect(image.style.display).toBe('inline-block')

  await io.report([{ target, isIntersecting: true }])
  expect(image.getAttribute('src')?.startsWith('blob:')).toBe(true)
  expect(image.style.width).toBe('320px')

  await act(async () => {
    fireEvent.load(image)
  })
  expect(image.style.width).toBe('')
  expect(image.style.display).toBe('')
})
