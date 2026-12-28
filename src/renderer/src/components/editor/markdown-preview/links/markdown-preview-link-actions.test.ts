import { beforeEach, describe, expect, it, vi } from 'vitest'
import type React from 'react'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  handleMarkdownPreviewLinkClick,
  type MarkdownPreviewLinkContext
} from './markdown-preview-link-actions'
const statRuntimePathMock = vi.fn()

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: (...args: unknown[]) => statRuntimePathMock(...args)
}))

const app = vi.hoisted(() => ({ state: {}, active: 'wt-1', listeners: new Set<() => void>() }))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => app.state,
    subscribe: (listener: () => void) => {
      app.listeners.add(listener)
      return () => app.listeners.delete(listener)
    }
  }
}))

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: (id: string) => (app.active = id)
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
  [String.raw`C:\attachments\release-notes.md`, './release-notes.md#summary'],
  [String.raw`\\server\share\release-notes.md`, './release-notes.md#summary'],
  [String.raw`C:\attachments\release-notes.md`, 'c:/attachments/release-notes.md#summary']
])('follows a same-document fragment in %s via %s', async (filePath, href) => {
  const context = createContext({
    isMac: false,
    sourceOwner: { kind: 'unknown' },
    sourceRoutingWorktreeId: null,
    worktreeRoot: null
  })
  await handleMarkdownPreviewLinkClick({
    event: createClickEvent(),
    href,
    filePath,
    context
  })

  expect(context.scrollToAnchor).toHaveBeenCalledExactlyOnceWith('summary')
})

describe('same-document Markdown navigation', () => {
  const filePath = '/repo/notes.md'
  const worktreesByRepo = {
    r: [makeWorktree({ id: 'wt-1', path: '/repo', repoId: 'r', hostId: 'local' })]
  }

  beforeEach(() => {
    app.state = { worktreesByRepo, repos: [{ id: 'r' }], activeWorktreeId: 'wt-1' }
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    statRuntimePathMock.mockReset()
  })

  it.each([true, false])('prefers the L1 heading only when it exists (%s)', async (hasHeading) => {
    statRuntimePathMock.mockResolvedValue({ isDirectory: false })
    const context = createContext({
      worktreesByRepo,
      scrollToAnchor: vi.fn(() => hasHeading),
      openFile: vi.fn().mockResolvedValue(undefined)
    })
    await handleMarkdownPreviewLinkClick({
      event: createClickEvent(),
      href: './notes.md#l1',
      filePath,
      context
    })

    expect(context.scrollToAnchor).toHaveBeenCalledExactlyOnceWith('l1')
    if (hasHeading) {
      expect(context.openFile).not.toHaveBeenCalled()
    } else {
      expect(context.openFile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ filePath, mode: 'edit' }),
        { requireSelectionForResult: true }
      )
    }
  })

  it.each(['#summary', './notes.md#summary'])(
    'supersedes a pending file open with %s',
    async (href) => {
      const stat = Promise.withResolvers<{ isDirectory: boolean }>()
      const started = Promise.withResolvers<void>()
      statRuntimePathMock.mockImplementationOnce(() => {
        started.resolve()
        return stat.promise
      })
      const context = createContext({ worktreesByRepo, scrollToAnchor: vi.fn(() => true) })
      const pendingOpen = handleMarkdownPreviewLinkClick({
        event: createClickEvent(),
        href: './another.md',
        filePath,
        context
      })
      await started.promise

      await handleMarkdownPreviewLinkClick({ event: createClickEvent(), href, filePath, context })
      stat.resolve({ isDirectory: false })
      await pendingOpen

      expect(context.scrollToAnchor).toHaveBeenCalledExactlyOnceWith('summary')
      expect(context.openMarkdownPreview).not.toHaveBeenCalled()
    }
  )
})
