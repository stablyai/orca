// #55399 regression: a `:line` link with no file name must never reach the OS or a remote host.
//
// The resolver test already pins `resolveMarkdownLinkTarget`; that is not enough. The bug this
// guards is positional: the refusal has to happen BEFORE the ssh/runtime branch, otherwise a
// modifier-click on a remote-owned preview still forwards the directory path (or the raw URL).
// These cases therefore assert on the calls the handlers make, not on the resolver's return.
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const openRemoteMarkdownFileWithSystemDefault = vi.fn()
const openMarkdownFileLinkWithSystemDefault = vi.fn()
const showRefusedMarkdownFileLinkToast = vi.fn()

vi.mock('../../markdown/link-routing/markdown-remote-file-system-open', () => ({
  openRemoteMarkdownFileWithSystemDefault: (...args: unknown[]) =>
    openRemoteMarkdownFileWithSystemDefault(...args)
}))
vi.mock('../../markdown/link-routing/markdown-file-link-system-open', () => ({
  openMarkdownFileLinkWithSystemDefault: (...args: unknown[]) =>
    openMarkdownFileLinkWithSystemDefault(...args)
}))
vi.mock('../../markdown/link-routing/markdown-refused-file-link-toast', () => ({
  showRefusedMarkdownFileLinkToast: (...args: unknown[]) =>
    showRefusedMarkdownFileLinkToast(...args)
}))
vi.mock('@/lib/links/link-open-request', () => ({ beginLinkOpenRequest: () => () => true }))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({}) }
}))
vi.mock('@/lib/files/os-open/local-path-open-guard', () => ({
  isLocalPathOpenBlocked: () => false,
  showLocalPathOpenBlockedToast: () => {}
}))
vi.mock('@/lib/links/ownership/link-source-local-open-owner', () => ({
  getLinkSourceLocalOpenOwner: () => ({})
}))

const { handleMarkdownPreviewSystemLinkClick } =
  await import('./markdown-preview-system-link-action')

/** A modifier-click whose OS target resolves to a file: URL, which is what the guard intercepts. */
function modifierClick(): React.MouseEvent {
  const event = {
    preventDefault: () => {},
    metaKey: true,
    ctrlKey: false,
    shiftKey: true,
    altKey: false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these modifier flags and preventDefault.
  return event as unknown as React.MouseEvent
}

function context(sourceOwner: { kind: string }) {
  const value = {
    isMac: true,
    sourceOwner,
    sourceRoutingWorktreeId: 'wt-1',
    worktreeRoot: '/repo',
    worktreesByRepo: {},
    sourceWorktree: undefined,
    resolvedSourceRuntimeEnvironmentId: undefined,
    activateMarkdownLink: () => {},
    openFile: () => {},
    openMarkdownPreview: () => {},
    setMarkdownViewMode: () => {},
    scrollToAnchor: () => {},
    filePath: '/repo/README.md'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only isMac/sourceOwner/routing/worktreeRoot; the rest are unused here.
  return value as unknown as Parameters<typeof handleMarkdownPreviewSystemLinkClick>[0]['context']
}

beforeEach(() => {
  openRemoteMarkdownFileWithSystemDefault.mockReset()
  openMarkdownFileLinkWithSystemDefault.mockReset()
  showRefusedMarkdownFileLinkToast.mockReset()
})

describe.each([
  ['ssh', { kind: 'ssh' }],
  ['runtime', { kind: 'runtime' }]
])('%s-owned preview, modifier-click on a link that names no file', (_name, sourceOwner) => {
  it.each([':30', 'docs/:30', '.:30', ':30#L5'])(
    'refuses %s without opening anything remotely',
    (href) => {
      const handled = handleMarkdownPreviewSystemLinkClick({
        event: modifierClick(),
        href,
        filePath: '/repo/README.md',
        context: context(sourceOwner)
      })

      expect(handled).toBe(true)
      // The whole point: no remote open, and no raw-URL fallback that would open `:30` itself.
      expect(openRemoteMarkdownFileWithSystemDefault).not.toHaveBeenCalled()
      expect(openMarkdownFileLinkWithSystemDefault).not.toHaveBeenCalled()
      expect(showRefusedMarkdownFileLinkToast).toHaveBeenCalledWith(href, '/repo/README.md')
    }
  )

  it('still opens a link that does name a file', () => {
    const handled = handleMarkdownPreviewSystemLinkClick({
      event: modifierClick(),
      href: 'docs/b.md:30',
      filePath: '/repo/README.md',
      context: context(sourceOwner)
    })

    expect(handled).toBe(true)
    expect(showRefusedMarkdownFileLinkToast).not.toHaveBeenCalled()
    expect(openRemoteMarkdownFileWithSystemDefault).toHaveBeenCalledTimes(1)
    expect(openRemoteMarkdownFileWithSystemDefault.mock.calls[0]![0]).toMatchObject({
      absolutePath: '/repo/docs/b.md'
    })
  })
})

describe('local preview, modifier-click on a link that names no file', () => {
  it('refuses :30 without handing the raw URL to the OS', () => {
    const handled = handleMarkdownPreviewSystemLinkClick({
      event: modifierClick(),
      href: ':30',
      filePath: '/repo/README.md',
      context: context({ kind: 'local' })
    })

    expect(handled).toBe(true)
    expect(openMarkdownFileLinkWithSystemDefault).not.toHaveBeenCalled()
    expect(showRefusedMarkdownFileLinkToast).toHaveBeenCalledWith(':30', '/repo/README.md')
  })
})
