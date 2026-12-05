// @vitest-environment happy-dom

import { useMemo } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { BotItemCommentFiles } from '@/components/bots/items/BotItemCommentFiles'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { TerminalLinkClickBehavior } from '@/components/terminal-pane/links/gestures/terminal-link-click-behavior'
import { NativeChatLinkProviders } from '../../links/actions/NativeChatLinkProviders'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import {
  useNativeChatExplicitFileOpener,
  useNativeChatFileLinkClick
} from '../../links/actions/use-native-chat-file-link-click'
import { handleChatAttachmentClick } from './native-chat-attachment-click'
import {
  NativeChatAttachmentOpener,
  NativeChatTextAttachments,
  type NativeChatAttachmentOpen
} from './NativeChatTextAttachments'

const STORE = '/Users/u/Library/Application Support/orca/agent-session-attachments'
const stored = (name: string): string => `${STORE}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d/${name}`
const WORKTREE_ID = 'repo::/repo'
const LINK_CONTEXT: NativeChatFileLinkContext = {
  worktreeId: WORKTREE_ID,
  worktreePath: '/repo',
  runtimeEnvironmentId: null
}

function seedLocalWorkspace(
  terminalLinkClickBehavior: TerminalLinkClickBehavior,
  openLinksInApp = true
) {
  const createBrowserTab = vi.fn<AppState['createBrowserTab']>((worktreeId, url, options) => ({
    id: 'browser-tab-1',
    worktreeId,
    url,
    title: options?.title ?? url,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 0
  }))
  const worktree: Worktree = {
    id: WORKTREE_ID,
    repoId: 'repo',
    path: '/repo',
    head: 'abc',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'main',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  useAppStore.setState({
    activeWorktreeId: WORKTREE_ID,
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '#888', addedAt: 0 }],
    worktreesByRepo: { repo: [worktree] },
    settings: { ...getDefaultSettings('/repo'), terminalLinkClickBehavior, openLinksInApp },
    getKnownWorktreeById: (id: string) => (id === WORKTREE_ID ? worktree : undefined),
    createBrowserTab
  })
  return { createBrowserTab }
}

function RealChatHost({
  paths,
  opener,
  onPopoverRequest,
  withLinks = true,
  renderItems = false
}: {
  paths: string[]
  opener: NativeChatAttachmentOpen
  onPopoverRequest: (request: LinkActionRequest) => void
  withLinks?: boolean
  renderItems?: boolean
}) {
  const onLinkClick = useNativeChatFileLinkClick(withLinks ? LINK_CONTEXT : null, onPopoverRequest)
  const openFile = useNativeChatExplicitFileOpener(withLinks ? LINK_CONTEXT : null)
  const links = useMemo(() => ({ onLinkClick, openFile }), [onLinkClick, openFile])
  const content = paths.map((path) => `@"${path}"`).join(' ')
  return (
    <NativeChatAttachmentOpener.Provider value={opener}>
      <NativeChatLinkProviders links={links}>
        {renderItems ? (
          <BotItemCommentFiles paths={paths} />
        ) : (
          <NativeChatTextAttachments content={content} structured renderText={() => null} />
        )}
      </NativeChatLinkProviders>
    </NativeChatAttachmentOpener.Provider>
  )
}

beforeEach(() => {
  Reflect.set(window, 'api', {
    fs: { stat: vi.fn().mockResolvedValue({ isDirectory: false }) },
    shell: { openFilePath: vi.fn().mockResolvedValue(true) },
    gh: { enqueuePRRefresh: vi.fn().mockResolvedValue(undefined) }
  })
})

afterEach(cleanup)

describe('chat attachment click routing with real link handler and settings', () => {
  it('opens the destination popover for a stored HTML card under default "actions" setting, and preview for .txt', () => {
    seedLocalWorkspace('actions', true)
    const opener: NativeChatAttachmentOpen = { canOpen: () => true, open: vi.fn() }
    const onPopoverRequest = vi.fn<(request: LinkActionRequest) => void>()

    render(
      <RealChatHost
        paths={[stored('compare.html'), stored('notes.txt')]}
        opener={opener}
        onPopoverRequest={onPopoverRequest}
      />
    )

    fireEvent.click(screen.getByText('compare.html'))
    expect(opener.open).not.toHaveBeenCalled()
    expect(onPopoverRequest).toHaveBeenCalledTimes(1)
    expect(onPopoverRequest.mock.calls[0][0].primary.label).toBe('Orca Browser')
    expect(onPopoverRequest.mock.calls[0][0].alternate?.label).toBe('System Browser')

    fireEvent.click(screen.getByText('notes.txt'))
    expect(opener.open).toHaveBeenCalledWith(stored('notes.txt'))
  })

  it('opens a stored HTML card directly in Orca Browser under "open" setting', async () => {
    const { createBrowserTab } = seedLocalWorkspace('open', true)
    const opener: NativeChatAttachmentOpen = { canOpen: () => true, open: vi.fn() }
    const onPopoverRequest = vi.fn<(request: LinkActionRequest) => void>()

    render(
      <RealChatHost
        paths={[stored('compare.html')]}
        opener={opener}
        onPopoverRequest={onPopoverRequest}
      />
    )

    fireEvent.click(screen.getByText('compare.html'))
    expect(opener.open).not.toHaveBeenCalled()
    expect(onPopoverRequest).not.toHaveBeenCalled()
    await waitFor(() => expect(createBrowserTab).toHaveBeenCalledTimes(1))
    expect(createBrowserTab.mock.calls[0][1]).toContain('compare.html')
  })

  it('falls back to opening the preview for stored HTML when terminalLinkClickBehavior is "none" (cards and items)', () => {
    seedLocalWorkspace('none', true)
    const cardOpener: NativeChatAttachmentOpen = { canOpen: () => true, open: vi.fn() }
    const onPopoverRequest = vi.fn<(request: LinkActionRequest) => void>()

    const { unmount } = render(
      <RealChatHost
        paths={[stored('compare.html')]}
        opener={cardOpener}
        onPopoverRequest={onPopoverRequest}
      />
    )
    fireEvent.click(screen.getByText('compare.html'))
    expect(cardOpener.open).toHaveBeenCalledWith(stored('compare.html'))
    expect(onPopoverRequest).not.toHaveBeenCalled()
    unmount()

    const itemOpener: NativeChatAttachmentOpen = { canOpen: () => true, open: vi.fn() }
    render(
      <RealChatHost
        paths={[stored('compare.html')]}
        opener={itemOpener}
        onPopoverRequest={onPopoverRequest}
        renderItems
      />
    )
    fireEvent.click(screen.getByText('compare.html'))
    expect(itemOpener.open).toHaveBeenCalledWith(stored('compare.html'))
    expect(onPopoverRequest).not.toHaveBeenCalled()
  })

  it('keeps direct Orca Browser open for HTML files outside the attachment store regardless of link-click setting', async () => {
    const { createBrowserTab } = seedLocalWorkspace('none', false)
    const opener: NativeChatAttachmentOpen = { canOpen: () => false, open: vi.fn() }
    const onPopoverRequest = vi.fn<(request: LinkActionRequest) => void>()

    render(
      <RealChatHost
        paths={['/repo/report.html']}
        opener={opener}
        onPopoverRequest={onPopoverRequest}
      />
    )

    fireEvent.click(screen.getByText('report.html'))
    expect(opener.open).not.toHaveBeenCalled()
    expect(onPopoverRequest).not.toHaveBeenCalled()
    await waitFor(() => expect(createBrowserTab).toHaveBeenCalledTimes(1))
    expect(createBrowserTab.mock.calls[0][1]).toContain('report.html')
  })

  it('falls back to preview for stored HTML when no link handler exists', () => {
    seedLocalWorkspace('actions', true)
    const opener: NativeChatAttachmentOpen = { canOpen: () => true, open: vi.fn() }

    render(
      <RealChatHost
        paths={[stored('compare.html')]}
        opener={opener}
        onPopoverRequest={vi.fn()}
        withLinks={false}
      />
    )

    fireEvent.click(screen.getByText('compare.html'))
    expect(opener.open).toHaveBeenCalledWith(stored('compare.html'))
  })

  it('keeps modified clicks on non-HTML composer pills opening the preview', () => {
    seedLocalWorkspace('actions', true)
    const openPreview = vi.fn()
    const onLinkClick = vi.fn()
    render(
      <button
        type="button"
        onClick={(event) =>
          handleChatAttachmentClick(event, {
            path: stored('notes.txt'),
            onLinkClick,
            openPreview,
            routeModifiedNonHtmlToLinkHandler: false
          })
        }
      >
        notes.txt
      </button>
    )
    fireEvent.click(screen.getByRole('button', { name: 'notes.txt' }), { metaKey: true })
    expect(openPreview).toHaveBeenCalledTimes(1)
    expect(onLinkClick).not.toHaveBeenCalled()
  })
})
