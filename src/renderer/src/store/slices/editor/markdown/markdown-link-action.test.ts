import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMarkdownLinkAction } from './markdown-link-action'
import type * as editorFocusReveal from '../focus/editor-focus-reveal'
import type { EditorGet } from '../types/editor-set-get'

const statRuntimePathMock = vi.fn()
const scheduleEditorLineRevealMock = vi.fn()

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: (...args: unknown[]) => statRuntimePathMock(...args)
}))

vi.mock('../focus/editor-focus-reveal', async (importOriginal) => ({
  ...(await importOriginal<typeof editorFocusReveal>()),
  scheduleEditorLineReveal: (...args: unknown[]) => scheduleEditorLineRevealMock(...args)
}))

const openFile = vi.fn()
const setPendingMarkdownAnchor = vi.fn()
const setMarkdownViewMode = vi.fn()

function click(rawHref: string): Promise<void> {
  const state = {
    activeGroupIdByWorktree: { 'wt-1': 'group-1' },
    // Why: a link outside the worktree opens only once the catalog proves the source is local.
    repos: [{ id: 'repo', path: '/repo' }],
    worktreesByRepo: { repo: [{ id: 'wt-1', repoId: 'repo', path: '/repo', hostId: 'local' }] },
    openFile,
    setPendingMarkdownAnchor,
    setMarkdownViewMode
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the action reads only the members above.
  const get = (() => state) as unknown as EditorGet
  const { activateMarkdownLink } = createMarkdownLinkAction(vi.fn(), get)
  return activateMarkdownLink(rawHref, {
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
})
