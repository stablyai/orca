// #55399: a Shift+modifier click on a `:line` link whose final segment is `.` or `..` must not
// reach a local or remote OS opener. The shared resolver refuses these inputs; this pins the
// rich-markdown entry so a future refactor cannot move the refusal after the OS/runtime branch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let clickedHref = ''
const openRemoteMarkdownFileWithSystemDefault = vi.fn()
const openMarkdownFileLinkWithSystemDefault = vi.fn()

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

function shiftClickOn(href: string, sourceOwner: { kind: string } = { kind: 'ssh' }) {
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
      getSnapshot: () => ({ sourceOwner })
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
  openRemoteMarkdownFileWithSystemDefault.mockReset()
  openMarkdownFileLinkWithSystemDefault.mockReset()
  vi.stubGlobal('window', { api: { shell: { pathExists: vi.fn().mockResolvedValue(true) } } })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each([
  ['ssh', { kind: 'ssh' }],
  ['local', { kind: 'local' }]
])('%s-owned rich markdown, Shift+modifier on a dot-directory :line link', (_name, owner) => {
  it.each(['.:30', '.:30#L5', 'docs/.:30', 'docs/.:30#L5', 'docs/..:30', 'docs/..:30#L5'])(
    'refuses %s without opening it anywhere',
    (href) => {
      expect(shiftClickOn(href, owner)).toBe(true)

      expect(openRemoteMarkdownFileWithSystemDefault).not.toHaveBeenCalled()
      expect(openMarkdownFileLinkWithSystemDefault).not.toHaveBeenCalled()
    }
  )

  it('still opens a link that names a file', async () => {
    expect(shiftClickOn('docs/b.md:30', owner)).toBe(true)

    if (owner.kind === 'ssh') {
      expect(openRemoteMarkdownFileWithSystemDefault).toHaveBeenCalledTimes(1)
    } else {
      await vi.waitFor(() => expect(openMarkdownFileLinkWithSystemDefault).toHaveBeenCalledTimes(1))
    }
  })
})
