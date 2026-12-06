// #55399: the preview's PLAIN click must stop a link that names no file before any opener runs.
//
// The resolver test pins the classification, but the failure mode fixed in PR #55434 is
// positional: a guard that sits after the ssh/runtime branch still forwards the directory (or the
// raw `:30`) to a remote host. That is why this asserts the opener calls, not the return value.
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const openRemoteMarkdownPreviewLink = vi.fn()
const openMarkdownFileLinkWithSystemDefault = vi.fn()
const openRemoteMarkdownFileWithSystemDefault = vi.fn()
const toastError = vi.fn()

vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))
vi.mock('./markdown-preview-link-open', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openRemoteMarkdownPreviewLink: (...args: unknown[]) => openRemoteMarkdownPreviewLink(...args)
}))
vi.mock('../../markdown/link-routing/markdown-file-link-system-open', () => ({
  openMarkdownFileLinkWithSystemDefault: (...args: unknown[]) =>
    openMarkdownFileLinkWithSystemDefault(...args)
}))
vi.mock('../../markdown/link-routing/markdown-remote-file-system-open', () => ({
  openRemoteMarkdownFileWithSystemDefault: (...args: unknown[]) =>
    openRemoteMarkdownFileWithSystemDefault(...args)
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

const { handleMarkdownPreviewLinkClick } = await import('./markdown-preview-link-actions')

const ssh = { kind: 'ssh' as const, connectionId: 'conn-1' }

function click(): React.MouseEvent {
  const value = {
    preventDefault: () => {},
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these modifier flags and preventDefault.
  return value as unknown as React.MouseEvent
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
    activateMarkdownLink: vi.fn(),
    openFile: () => {},
    openMarkdownPreview: () => {},
    setMarkdownViewMode: () => {},
    scrollToAnchor: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only isMac/sourceOwner/routing/worktreeRoot/activateMarkdownLink.
  return value as unknown as Parameters<typeof handleMarkdownPreviewLinkClick>[0]['context']
}

beforeEach(() => {
  for (const mock of [
    openRemoteMarkdownPreviewLink,
    openMarkdownFileLinkWithSystemDefault,
    openRemoteMarkdownFileWithSystemDefault,
    toastError
  ]) {
    mock.mockReset()
  }
})

describe('preview plain click on a remote-owned file', () => {
  it('refuses a link that names no file without opening it anywhere', async () => {
    const ctx = context(ssh)
    await handleMarkdownPreviewLinkClick({
      event: click(),
      href: ':30',
      filePath: '/repo/README.md',
      context: ctx
    })

    expect(openRemoteMarkdownPreviewLink).not.toHaveBeenCalled()
    expect(openRemoteMarkdownFileWithSystemDefault).not.toHaveBeenCalled()
    expect(openMarkdownFileLinkWithSystemDefault).not.toHaveBeenCalled()
    expect(ctx.activateMarkdownLink).not.toHaveBeenCalled()
    // The refusal is explained: the real toast module decides, against the real resolver.
    expect(toastError.mock.calls[0]?.[0]).toContain(':30')
  })

  it('still opens a link that does name a file', async () => {
    await handleMarkdownPreviewLinkClick({
      event: click(),
      href: 'docs/b.md:30',
      filePath: '/repo/README.md',
      context: context(ssh)
    })

    expect(toastError).not.toHaveBeenCalled()
    expect(openRemoteMarkdownPreviewLink).toHaveBeenCalledTimes(1)
    expect(openRemoteMarkdownPreviewLink.mock.calls[0]![0]).toMatchObject({
      absolutePath: '/repo/docs/b.md',
      lineTarget: { line: 30 }
    })
  })
})
