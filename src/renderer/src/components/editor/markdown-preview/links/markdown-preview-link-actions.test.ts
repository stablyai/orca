import { beforeEach, describe, expect, it, vi } from 'vitest'
import type React from 'react'
import {
  handleMarkdownPreviewLinkClick,
  type MarkdownPreviewLinkContext
} from './markdown-preview-link-actions'
import { handleMarkdownPreviewSystemLinkClick } from './markdown-preview-system-link-action'

const statRuntimePathMock = vi.fn()
const openMarkdownFileLinkWithSystemDefaultMock = vi.fn()
const openRemoteMarkdownFileWithSystemDefaultMock = vi.fn()
const { placement, openExternal } = vi.hoisted(() => ({
  placement: vi.fn(),
  openExternal: vi.fn()
}))

vi.mock('@/store/bots/bot-chat-document-tabs', () => ({ botChatResultPlacement: placement }))
vi.mock('../../markdown/link-routing/markdown-external-url-open', () => ({
  openMarkdownExternalUrl: openExternal
}))

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: (...args: unknown[]) => statRuntimePathMock(...args)
}))

vi.mock('../../markdown/link-routing/markdown-file-link-system-open', () => ({
  openMarkdownFileLinkWithSystemDefault: (...args: unknown[]) =>
    openMarkdownFileLinkWithSystemDefaultMock(...args)
}))

vi.mock('../../markdown/link-routing/markdown-remote-file-system-open', () => ({
  openRemoteMarkdownFileWithSystemDefault: (...args: unknown[]) =>
    openRemoteMarkdownFileWithSystemDefaultMock(...args)
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({})
  }
}))

function createContext(
  overrides: Partial<MarkdownPreviewLinkContext> = {}
): MarkdownPreviewLinkContext {
  return {
    isMac: true,
    sourceOwner: { kind: 'local' },
    sourceRoutingWorktreeId: 'wt-1',
    resolvedSourceRuntimeEnvironmentId: null,
    worktreeRoot: '/repo',
    // No known worktree matches, so an accepted file link would reach activateMarkdownLink.
    worktreesByRepo: {},
    sourceWorktree: null,
    activateMarkdownLink: vi.fn(),
    openFile: vi.fn(),
    openMarkdownPreview: vi.fn(),
    setMarkdownViewMode: vi.fn(),
    scrollToAnchor: vi.fn(),
    ...overrides
  }
}

function createClickEvent(
  overrides: Partial<Pick<React.MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>> = {}
): React.MouseEvent {
  const event: Pick<React.MouseEvent, 'preventDefault' | 'metaKey' | 'ctrlKey' | 'shiftKey'> = {
    preventDefault: vi.fn(),
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link handlers read only preventDefault and the modifier keys.
  return event as React.MouseEvent
}

it.each([
  { isMac: true, modifiers: { metaKey: true, shiftKey: true }, held: true },
  { isMac: false, modifiers: { ctrlKey: true, shiftKey: true }, held: true },
  { isMac: true, modifiers: { metaKey: true }, held: false }
])('passes the result-list HTTP modifier on to routing ($isMac, $held)', async (row) => {
  placement.mockReturnValueOnce({ groupId: 'right' })
  openExternal.mockClear()
  await handleMarkdownPreviewLinkClick({
    event: createClickEvent(row.modifiers),
    href: 'https://example.invalid/report',
    filePath: '/repo/결과물.md',
    context: createContext({ isMac: row.isMac })
  })
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(
    'https://example.invalid/report',
    expect.objectContaining({ modifierHeld: row.held })
  )
})

describe('markdown preview link refusal for empty-basename :line links', () => {
  beforeEach(() => {
    statRuntimePathMock.mockReset()
    openMarkdownFileLinkWithSystemDefaultMock.mockReset()
    openRemoteMarkdownFileWithSystemDefaultMock.mockReset()
  })

  it.each([':30#L5', ':30', 'docs/:30#L5', 'docs/:30'])(
    'plain click refuses %s without stat, activation, or OS handoff',
    async (href) => {
      const context = createContext()
      await handleMarkdownPreviewLinkClick({
        event: createClickEvent(),
        href,
        filePath: '/repo/README.md',
        context
      })

      expect(statRuntimePathMock).not.toHaveBeenCalled()
      expect(context.activateMarkdownLink).not.toHaveBeenCalled()
      expect(openMarkdownFileLinkWithSystemDefaultMock).not.toHaveBeenCalled()
    }
  )

  it('plain click still activates a :line link that names a file', async () => {
    const context = createContext()
    await handleMarkdownPreviewLinkClick({
      event: createClickEvent(),
      href: 'docs/a.ts:30',
      filePath: '/repo/README.md',
      context
    })

    expect(context.activateMarkdownLink).toHaveBeenCalledTimes(1)
  })

  it.each([':30#L5', ':30', 'docs/:30#L5', 'docs/:30'])(
    'Cmd+Shift click refuses %s without OS handoff',
    (href) => {
      const context = createContext()
      const handled = handleMarkdownPreviewSystemLinkClick({
        event: createClickEvent({ metaKey: true, shiftKey: true }),
        href,
        filePath: '/repo/README.md',
        context
      })

      expect(handled).toBe(true)
      expect(openMarkdownFileLinkWithSystemDefaultMock).not.toHaveBeenCalled()
      expect(openRemoteMarkdownFileWithSystemDefaultMock).not.toHaveBeenCalled()
    }
  )
})
