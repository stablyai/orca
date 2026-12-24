import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMarkdownLinkAction } from './markdown-link-action'
import { beginLinkOpenRequest, takeLinkOpenOrder } from '@/lib/links/link-open-request'
import type * as editorFocusReveal from '../focus/editor-focus-reveal'
import type { AppStoreGet } from '../../../types'

const statRuntimePathMock = vi.fn()
const scheduleEditorLineRevealMock = vi.fn()
const activateAndRevealWorkspaceMock = vi.fn((..._args: unknown[]) => true)
const toastErrorMock = vi.fn()

vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => toastErrorMock(...args) }
}))

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: (...args: unknown[]) => statRuntimePathMock(...args)
}))

// Why: no worktree in this catalog is SSH; with no live store the lookup would answer "unknown".
vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: () => null
}))

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: (...args: unknown[]) => activateAndRevealWorkspaceMock(...args)
}))

vi.mock('../focus/editor-focus-reveal', async (importOriginal) => ({
  ...(await importOriginal<typeof editorFocusReveal>()),
  scheduleEditorLineReveal: (...args: unknown[]) => scheduleEditorLineRevealMock(...args)
}))

const openFile = vi.fn()
const setPendingMarkdownAnchor = vi.fn()
const setMarkdownViewMode = vi.fn()

function click(rawHref: string, clickOrder = takeLinkOpenOrder()): Promise<void> {
  const state = {
    activeGroupIdByWorktree: { 'wt-1': 'group-1' },
    // Why: a link outside the worktree opens only once the catalog proves the source is local.
    repos: [{ id: 'repo', path: '/repo' }],
    worktreesByRepo: {
      repo: [
        { id: 'wt-1', repoId: 'repo', path: '/repo', hostId: 'local' },
        { id: 'wt-2', repoId: 'repo', path: '/repo-feat', hostId: 'local' },
        { id: 'wt-3', repoId: 'repo', path: '/repo-runtime', hostId: 'runtime:env-1' }
      ]
    },
    openFile,
    setPendingMarkdownAnchor,
    setMarkdownViewMode
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the action reads only the members above.
  const get = (() => state) as unknown as AppStoreGet
  const { activateMarkdownLink } = createMarkdownLinkAction(vi.fn(), get)
  return activateMarkdownLink(clickOrder, rawHref, {
    sourceFilePath: '/repo/docs/index.md',
    worktreeId: 'wt-1',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: null,
    sourceOwner: { kind: 'local' }
  })
}

describe('activateMarkdownLink', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    statRuntimePathMock.mockResolvedValue({ isDirectory: false })
    // Why: openFile returns the id it opened or reused (e.g. a WSL alias tab), which may differ from the path.
    openFile.mockReturnValue('file-guide')
  })

  it.each([
    ['guide.md#install', '/repo/docs/guide.md'],
    ['../../notes/guide.md#install', '/notes/guide.md']
  ])('opens %s as a file and schedules its heading anchor', async (href, filePath) => {
    await click(href)

    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({ filePath, mode: 'edit' }),
      expect.anything()
    )
    expect(setPendingMarkdownAnchor).toHaveBeenCalledWith({
      fileId: 'file-guide',
      anchor: 'install'
    })
    expect(setMarkdownViewMode).not.toHaveBeenCalled()
    expect(scheduleEditorLineRevealMock).not.toHaveBeenCalled()
  })

  it.each([
    ['guide.md#L10', '/repo/docs/guide.md'],
    ['../../notes/guide.md#L10', '/notes/guide.md']
  ])('keeps the %s line fragment on the source editor reveal', async (href, filePath) => {
    await click(href)

    expect(openFile).toHaveBeenCalledTimes(1)
    expect(setPendingMarkdownAnchor).not.toHaveBeenCalled()
    expect(scheduleEditorLineRevealMock).toHaveBeenCalledWith(
      expect.anything(),
      filePath,
      10,
      undefined,
      'file-guide'
    )
    expect(setMarkdownViewMode).toHaveBeenCalledWith('file-guide', 'source')
  })

  it.each([
    ['guide.md', '/repo/docs/guide.md'],
    ['data.json#install', '/repo/docs/data.json']
  ])('opens %s as a plain file with no anchor', async (href, filePath) => {
    await click(href)

    expect(setPendingMarkdownAnchor).not.toHaveBeenCalled()
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ filePath }), expect.anything())
    expect(scheduleEditorLineRevealMock).not.toHaveBeenCalled()
  })

  it('opens a link into another local worktree in that worktree', async () => {
    await click('../../repo-feat/docs/guide.md')

    expect(activateAndRevealWorkspaceMock).toHaveBeenCalledWith('wt-2', expect.anything())
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/repo-feat/docs/guide.md',
        relativePath: 'docs/guide.md',
        worktreeId: 'wt-2'
      }),
      expect.anything()
    )
  })

  it.each([
    [
      'a missing file',
      () => statRuntimePathMock.mockRejectedValue(new Error('ENOENT')),
      'File not found: docs/guide.md'
    ],
    [
      'a directory',
      () => statRuntimePathMock.mockResolvedValue({ isDirectory: true }),
      'Cannot open directory: docs/guide.md'
    ]
  ])(
    'reports %s in another local worktree without switching to it',
    async (_kind, arrange, message) => {
      arrange()

      await click('../../repo-feat/docs/guide.md')

      expect(toastErrorMock).toHaveBeenCalledWith(message)
      expect(activateAndRevealWorkspaceMock).not.toHaveBeenCalled()
      expect(openFile).not.toHaveBeenCalled()
    }
  )

  it('keeps a link into a runtime-hosted worktree in the source worktree', async () => {
    await click('../../repo-runtime/docs/guide.md')

    expect(activateAndRevealWorkspaceMock).not.toHaveBeenCalled()
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/repo-runtime/docs/guide.md',
        worktreeId: 'wt-1'
      }),
      expect.anything()
    )
  })

  it('leaves a newer open alone when an older click only now reaches the file system', async () => {
    const olderClick = takeLinkOpenOrder()
    const newerIsCurrent = beginLinkOpenRequest()

    await click('guide.md', olderClick)

    expect(newerIsCurrent()).toBe(true)
    expect(openFile).not.toHaveBeenCalled()
  })

  it('opens only the last of two clicks that waited together', async () => {
    const [first, second] = [takeLinkOpenOrder(), takeLinkOpenOrder()]

    await Promise.all([click('first.md', first), click('second.md', second)])

    expect(openFile.mock.calls.map(([file]) => file.filePath)).toEqual(['/repo/docs/second.md'])
  })
})
