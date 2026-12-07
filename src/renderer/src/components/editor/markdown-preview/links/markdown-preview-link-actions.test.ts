import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

vi.mock('@/lib/links/ownership/link-source-local-open-owner', () => ({
  getLinkSourceLocalOpenOwner: () => 'local'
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

describe('dot-directory :line links name no file', () => {
  const pathExistsMock = vi.fn()

  beforeEach(() => {
    pathExistsMock.mockReset()
    pathExistsMock.mockResolvedValue(true)
    vi.stubGlobal('window', { api: { shell: { pathExists: pathExistsMock } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const dotDirectories = [
    '.:30',
    '.:30#L5',
    'docs/.:30',
    'docs/.:30#L5',
    'docs/..:30',
    'docs/..:30#L5'
  ]

  it.each(dotDirectories)(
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

  it.each(dotDirectories)(
    'Cmd+Shift click refuses %s without path probing or OS handoff',
    (href) => {
      const context = createContext()
      const handled = handleMarkdownPreviewSystemLinkClick({
        event: createClickEvent({ metaKey: true, shiftKey: true }),
        href,
        filePath: '/repo/README.md',
        context
      })

      expect(handled).toBe(true)
      expect(pathExistsMock).not.toHaveBeenCalled()
      expect(openMarkdownFileLinkWithSystemDefaultMock).not.toHaveBeenCalled()
      expect(openRemoteMarkdownFileWithSystemDefaultMock).not.toHaveBeenCalled()
    }
  )

  it('still activates a file whose path passes through a dot directory', async () => {
    const context = createContext()
    await handleMarkdownPreviewLinkClick({
      event: createClickEvent(),
      href: 'docs/../src/a.ts:30',
      filePath: '/repo/README.md',
      context
    })

    expect(context.activateMarkdownLink).toHaveBeenCalledTimes(1)
  })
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
