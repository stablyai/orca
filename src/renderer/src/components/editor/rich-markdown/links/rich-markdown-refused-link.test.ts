// #55399: rich-markdown Shift+modifier click must refuse a link that names no file.
//
// The guard here predates the upstream refactor, so the risk is a future cleanup deleting it or
// moving it after the ssh/runtime branch. Asserting the openers keeps that from passing silently.
import { beforeEach, describe, expect, it, vi } from 'vitest'

let clickedHref = ''
const openRemoteMarkdownFileWithSystemDefault = vi.fn()
const openMarkdownFileLinkWithSystemDefault = vi.fn()
const toastError = vi.fn()

vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))
vi.mock('./rich-markdown-link-dom-events', () => ({ getClickedLinkHref: () => clickedHref }))
vi.mock('../../markdown/link-routing/markdown-remote-file-system-open', () => ({
  openRemoteMarkdownFileWithSystemDefault: (...args: unknown[]) =>
    openRemoteMarkdownFileWithSystemDefault(...args)
}))
vi.mock('../../markdown/link-routing/markdown-file-link-system-open', () => ({
  openMarkdownFileLinkWithSystemDefault: (...args: unknown[]) =>
    openMarkdownFileLinkWithSystemDefault(...args)
}))
vi.mock('@/lib/links/link-open-request', () => ({ beginLinkOpenRequest: () => () => true }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/lib/files/os-open/local-path-open-guard', () => ({
  isLocalPathOpenBlocked: () => false,
  showLocalPathOpenBlockedToast: () => {}
}))
vi.mock('@/lib/links/ownership/link-source-local-open-owner', () => ({
  getLinkSourceLocalOpenOwner: () => ({})
}))
vi.mock('../review/rich-markdown-review-annotations', () => ({
  getRichMarkdownCommentAtPos: () => null
}))

const { handleRichMarkdownEditorClick } = await import('./rich-markdown-editor-click-routing')

/** A Shift+modifier click on the link under the cursor, owned by an ssh host. */
function shiftClickOn(href: string) {
  clickedHref = href
  const activateMarkdownLink = vi.fn()
  const options = {
    activateMarkdownLink,
    editorRef: { current: {} },
    event: {
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      target: null,
      preventDefault: () => {}
    },
    filePath: '/repo/README.md',
    isMac: true,
    htmlSuperscriptLinkContext: {
      getSnapshot: () => ({ sourceOwner: { kind: 'ssh', connectionId: 'conn-1' } })
    },
    markdownCommentsRef: { current: [] },
    markdownSourceLineOffsetRef: { current: 0 },
    onOpenDocLinkRef: { current: null },
    pos: 0,
    rootRef: { current: null },
    runtimeEnvironmentId: null,
    scrollRichMarkdownReviewNoteCardIntoView: () => {},
    view: { state: { doc: { resolve: () => ({ nodeBefore: null }), nodeAt: () => null } } },
    worktreeId: 'wt-1',
    worktreeRoot: '/repo'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the fields set above.
  return handleRichMarkdownEditorClick(options as never)
}

beforeEach(() => {
  clickedHref = ''
  for (const mock of [
    openRemoteMarkdownFileWithSystemDefault,
    openMarkdownFileLinkWithSystemDefault,
    toastError
  ]) {
    mock.mockReset()
  }
})

describe('rich-markdown Shift+modifier click on an ssh-owned file', () => {
  it('refuses a link that names no file without opening it anywhere', () => {
    expect(shiftClickOn(':30')).toBe(true)

    expect(openRemoteMarkdownFileWithSystemDefault).not.toHaveBeenCalled()
    expect(openMarkdownFileLinkWithSystemDefault).not.toHaveBeenCalled()
    expect(toastError.mock.calls[0]?.[0]).toContain(':30')
  })

  it('still opens a link that does name a file', () => {
    expect(shiftClickOn('docs/b.md:30')).toBe(true)

    expect(toastError).not.toHaveBeenCalled()
    expect(openRemoteMarkdownFileWithSystemDefault).toHaveBeenCalledTimes(1)
    expect(openRemoteMarkdownFileWithSystemDefault.mock.calls[0]![0]).toMatchObject({
      absolutePath: '/repo/docs/b.md'
    })
  })
})
