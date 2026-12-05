// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import IpynbViewer from './IpynbViewer'
import { readLocalImagePreview } from '../../document-images/local-image-src-reader'
import { resetLocalImageCacheState } from '../../document-images/local-image-src-cache'
import { useAppStore } from '@/store/index'

vi.hoisted(() => {
  // The kernel store subscribes to kernel frames when the viewer's module graph loads.
  Object.assign(window, { api: { notebook: { onKernelFrame: () => () => {} } } })
})
vi.mock('../../document-images/local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

afterEach(() => {
  cleanup()
  useAppStore.setState({ openFiles: [] })
  resetLocalImageCacheState()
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
