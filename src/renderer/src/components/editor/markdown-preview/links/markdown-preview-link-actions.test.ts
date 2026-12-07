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
    worktreesByRepo: {
      repo1: [{ id: 'wt-1', path: '/repo' } as never]
    },
    sourceWorktree: { id: 'wt-1', path: '/repo' } as never,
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
  return {
    preventDefault: vi.fn(),
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    ...overrides
  } as unknown as React.MouseEvent
}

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
