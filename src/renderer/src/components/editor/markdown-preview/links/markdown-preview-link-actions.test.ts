import { beforeEach, describe, expect, it, vi } from 'vitest'
import type React from 'react'
import {
  setWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { signalWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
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

it.each([String.raw`C:\attachments\release-notes.md`, String.raw`\\server\share\release-notes.md`])(
  'follows a same-document relative fragment in %s',
  async (filePath) => {
    const context = createContext({
      isMac: false,
      sourceOwner: { kind: 'unknown' },
      sourceRoutingWorktreeId: null,
      worktreeRoot: null
    })
    await handleMarkdownPreviewLinkClick({
      event: createClickEvent(),
      href: './release-notes.md#summary',
      filePath,
      context
    })

    expect(context.scrollToAnchor).toHaveBeenCalledExactlyOnceWith('summary')
  }
)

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

describe('markdown preview OS handoff of a bare % file name outside every workspace', () => {
  beforeEach(() => {
    openMarkdownFileLinkWithSystemDefaultMock.mockReset()
  })

  it.each([
    ['./50%off.pdf', 'file:///repo/50%25off.pdf'],
    ['./100%.md', 'file:///repo/100%25.md']
  ])('hands %s to the OS as %s', async (href, uri) => {
    await handleMarkdownPreviewLinkClick({
      event: createClickEvent(),
      href,
      filePath: '/repo/README.md',
      context: createContext({ sourceRoutingWorktreeId: null })
    })

    expect(openMarkdownFileLinkWithSystemDefaultMock).toHaveBeenCalledWith(uri, null)
  })

  it('Cmd+Shift click hands a bare % file name to the OS escaped', () => {
    handleMarkdownPreviewSystemLinkClick({
      event: createClickEvent({ metaKey: true, shiftKey: true }),
      href: './50%off.pdf',
      filePath: '/repo/README.md',
      context: createContext({ sourceRoutingWorktreeId: null })
    })

    expect(openMarkdownFileLinkWithSystemDefaultMock).toHaveBeenCalledWith(
      'file:///repo/50%25off.pdf',
      null
    )
  })
})

const stay = () => {}
const select = (activeWorktreeId: string) => {
  Object.assign(app.state, { activeWorktreeId })
  app.listeners.forEach((listener) => listener())
}
const switchUnsignaled = () => select('wt-3')
const roundTripUnsignaled = () => ['wt-3', 'wt-1'].forEach(select)

it.each([
  ['this window holds it', {}, stay, 'wt-2', 'wt-2'],
  [
    'another window holds it',
    { [workspaceIdentityForRenderer('wt-2', 'local')]: 'o' },
    stay,
    'wt-1',
    'wt-1'
  ],
  ['a workspace was opened meanwhile', {}, signalWorkspaceActivation, 'wt-2', 'wt-1'],
  ['the selection changed meanwhile', {}, switchUnsignaled, 'wt-2', 'wt-1'],
  ['the selection went away and back', {}, roundTripUnsignaled, 'wt-2', 'wt-1']
])(
  'activates a linked worktree only when it should: %s',
  async (_, owners, duringStat, targetWorktreeId, onScreen) => {
    const rows = ['/repo', '/other'].map((path, i) => ({ id: `wt-${i + 1}`, path, repoId: 'r' }))
    const worktreesByRepo = { r: rows.map((row) => ({ ...row, hostId: 'local' })) }
    app.state = { worktreesByRepo, repos: [{ id: 'r' }], activeWorktreeId: 'wt-1' }
    app.active = 'wt-1'
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: owners })
    statRuntimePathMock.mockImplementation(async () => {
      duringStat()
      return { isDirectory: false }
    })
    const opened: string[] = []
    await handleMarkdownPreviewLinkClick({
      event: createClickEvent(),
      href: '../other/notes.md',
      filePath: '/repo/README.md',
      context: Object.assign(createContext(), {
        worktreesByRepo,
        openMarkdownPreview: (file: { worktreeId: string }) =>
          opened.push(file.worktreeId, app.active)
      })
    })
    expect(opened).toEqual([targetWorktreeId, onScreen])
  }
)
