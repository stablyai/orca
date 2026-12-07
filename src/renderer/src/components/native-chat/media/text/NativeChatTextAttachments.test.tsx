// @vitest-environment happy-dom

import { createRef, useMemo } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { BotItemCommentFiles } from '@/components/bots/items/BotItemCommentFiles'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatMessageCopyText } from '../../../../../../shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { queuedMessageEditableText } from '../../../../../../shared/native-chat/input/queued-messages/queued-message-edit'
import type { TerminalLinkClickBehavior } from '@/components/terminal-pane/links/gestures/terminal-link-click-behavior'
import { NativeChatLinkProviders } from '../../links/actions/NativeChatLinkProviders'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import {
  useNativeChatExplicitFileOpener,
  useNativeChatFileLinkClick
} from '../../links/actions/use-native-chat-file-link-click'
import { NativeChatUserMessageRow } from '../../messages/rows/NativeChatUserMessageRow'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import {
  NativeChatAttachmentOpener,
  NativeChatTextAttachments,
  type NativeChatAttachmentOpen
} from './NativeChatTextAttachments'

const STORE = '/Users/u/Library/Application Support/orca/agent-session-attachments'
const stored = (name: string): string => `${STORE}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d/${name}`
const WORKTREE_ID = 'repo::/repo'
const WORKTREE: Worktree = {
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

function seedStore(behavior: TerminalLinkClickBehavior, openLinksInApp = true) {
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
  const openFileForLink = vi.fn<AppState['openFileForLink']>((file) => ({
    fileId: file.filePath,
    viewStateId: 'view-1',
    groupId: 'group-1'
  }))
  useAppStore.setState({
    activeWorktreeId: WORKTREE_ID,
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '#888', addedAt: 0 }],
    worktreesByRepo: { repo: [WORKTREE] },
    settings: {
      ...getDefaultSettings('/repo'),
      terminalLinkClickBehavior: behavior,
      openLinksInApp
    },
    getKnownWorktreeById: (id: string) => (id === WORKTREE_ID ? WORKTREE : undefined),
    createBrowserTab,
    openFileForLink
  })
  return { createBrowserTab, openFileForLink }
}

function RealChatHost({
  path,
  opener,
  onPopoverRequest,
  linkContext,
  surface = 'card'
}: {
  path: string
  opener: NativeChatAttachmentOpen
  onPopoverRequest: (request: LinkActionRequest) => void
  linkContext: NativeChatFileLinkContext | null
  surface?: 'card' | 'item'
}) {
  const onLinkClick = useNativeChatFileLinkClick(linkContext, onPopoverRequest)
  const openFile = useNativeChatExplicitFileOpener(linkContext)
  const links = useMemo(() => ({ onLinkClick, openFile }), [onLinkClick, openFile])
  return (
    <NativeChatAttachmentOpener.Provider value={opener}>
      <NativeChatLinkProviders links={links}>
        {surface === 'item' ? (
          <BotItemCommentFiles paths={[path]} />
        ) : (
          <NativeChatTextAttachments content={`@"${path}"`} structured renderText={() => null} />
        )}
      </NativeChatLinkProviders>
    </NativeChatAttachmentOpener.Provider>
  )
}

beforeEach(() => {
  localStorage.clear()
  clearNativeChatComposerDraftsForTests()
  Reflect.set(window, 'api', {
    fs: { stat: vi.fn().mockResolvedValue({ isDirectory: false }) },
    shell: { openFilePath: vi.fn().mockResolvedValue(true) },
    gh: { enqueuePRRefresh: vi.fn().mockResolvedValue(undefined) },
    ui: { writeClipboardText: vi.fn().mockResolvedValue(undefined) }
  })
})

afterEach(cleanup)

type Case = [
  name: string,
  path: string,
  opts: {
    surface?: 'card' | 'item'
    behavior: TerminalLinkClickBehavior
    openLinksInApp?: boolean
    canPreview?: boolean
    withLinks?: boolean
    remote?: boolean
    metaKey?: boolean
    outcome: 'popover' | 'browser' | 'editor' | 'preview'
    popover?: [string, string | undefined]
    tooltipPrefix?: string
  }
]

describe('shared chat attachment click rule', () => {
  it.each<Case>([
    [
      'stored HTML card under "actions" opens destination popover with Open file label',
      stored('compare.html'),
      {
        behavior: 'actions',
        outcome: 'popover',
        popover: ['Orca Browser', 'System Browser'],
        tooltipPrefix: 'Open file:'
      }
    ],
    [
      'stored HTML card under "open" opens Orca Browser directly',
      stored('compare.html'),
      { behavior: 'open', outcome: 'browser' }
    ],
    [
      'stored HTML card under "none" falls back to preview',
      stored('compare.html'),
      { behavior: 'none', outcome: 'preview' }
    ],
    [
      'stored HTML item under "none" falls back to preview',
      stored('compare.html'),
      { surface: 'item', behavior: 'none', outcome: 'preview' }
    ],
    [
      'stored HTML card without a link handler falls back to preview',
      stored('compare.html'),
      { behavior: 'actions', withLinks: false, outcome: 'preview' }
    ],
    [
      'non-store HTML card keeps direct Orca Browser open under "none"',
      '/repo/report.html',
      { behavior: 'none', openLinksInApp: false, canPreview: false, outcome: 'browser' }
    ],
    [
      'stored non-HTML card opens preview on plain click',
      stored('notes.txt'),
      { behavior: 'actions', outcome: 'preview', tooltipPrefix: 'Preview attachment:' }
    ],
    [
      'stored non-HTML card routes modified click to link handler',
      stored('notes.txt'),
      { behavior: 'actions', metaKey: true, outcome: 'editor' }
    ],
    [
      'stored non-HTML item with no preview routes to link handler',
      stored('notes.txt'),
      {
        surface: 'item',
        behavior: 'actions',
        canPreview: false,
        outcome: 'popover',
        popover: ['Open file', 'Open with default app']
      }
    ],
    [
      'remote stored HTML card routes to remote link handler actions',
      stored('remote.html'),
      {
        behavior: 'actions',
        remote: true,
        outcome: 'popover',
        popover: ['Open file', 'Download & open with default app']
      }
    ]
  ])('%s', async (_name, path, opts) => {
    const { createBrowserTab, openFileForLink } = seedStore(
      opts.behavior,
      opts.openLinksInApp ?? true
    )
    const opener: NativeChatAttachmentOpen = {
      canOpen: () => opts.canPreview ?? true,
      open: vi.fn()
    }
    const onPopoverRequest = vi.fn<(request: LinkActionRequest) => void>()
    const linkContext: NativeChatFileLinkContext | null =
      opts.withLinks === false
        ? null
        : {
            worktreeId: WORKTREE_ID,
            worktreePath: '/repo',
            runtimeEnvironmentId: opts.remote ? 'env-1' : null
          }

    render(
      <RealChatHost
        path={path}
        opener={opener}
        onPopoverRequest={onPopoverRequest}
        linkContext={linkContext}
        surface={opts.surface}
      />
    )

    const label = path.split('/').pop()!
    const target = screen.getByText(label)
    if (opts.tooltipPrefix) {
      expect(target.closest('button')?.getAttribute('title')).toMatch(
        new RegExp(`^${opts.tooltipPrefix}`)
      )
    }

    fireEvent.click(target, opts.metaKey ? { metaKey: true } : undefined)

    if (opts.outcome === 'preview') {
      expect(opener.open).toHaveBeenCalledWith(path)
      expect(onPopoverRequest).not.toHaveBeenCalled()
    } else if (opts.outcome === 'popover') {
      expect(opener.open).not.toHaveBeenCalled()
      expect(onPopoverRequest).toHaveBeenCalledTimes(1)
      expect([
        onPopoverRequest.mock.calls[0][0].primary.label,
        onPopoverRequest.mock.calls[0][0].alternate?.label
      ]).toEqual(opts.popover)
    } else if (opts.outcome === 'editor') {
      expect(opener.open).not.toHaveBeenCalled()
      await waitFor(() => expect(openFileForLink).toHaveBeenCalledTimes(1))
    } else {
      expect(opener.open).not.toHaveBeenCalled()
      expect(onPopoverRequest).not.toHaveBeenCalled()
      await waitFor(() => expect(createBrowserTab).toHaveBeenCalledTimes(1))
      expect(createBrowserTab.mock.calls[0][1]).toContain(label)
    }
  })
})

describe('sent user bubble attachment token hiding', () => {
  const userMessage = (text: string): NativeChatMessage => ({
    id: 'msg-user-1',
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text }]
  })

  it('hides the carded path from bubble text while keeping the card, Copy, and Edit intact', async () => {
    const raw = '@"/Users/alex/Downloads/quarterly report 2.pdf" sorry heres the full one'
    const message = userMessage(raw)
    const content = deriveNativeChatRowContent(message.blocks)
    const { result } = renderHook(() =>
      useNativeChatPendingDelivery({
        paneKey: 'pane:test',
        agent: 'claude',
        session: { messages: [] }
      })
    )
    let pendingId = ''
    act(() => {
      pendingId = result.current.record(raw)
    })
    act(() => result.current.reject(pendingId))
    const notice = result.current.notices.get(`pending:${pendingId}`)

    const view = render(
      <TooltipProvider>
        <NativeChatUserMessageRow
          message={message}
          markdown={content.markdown}
          prose={content.prose}
          rowRef={createRef()}
          onRefolded={() => {}}
          structuredAttachments
          deliveryNotice={notice}
        />
      </TooltipProvider>
    )

    expect(screen.getByText('sorry heres the full one')).toBeTruthy()
    expect(screen.getByText('quarterly report 2.pdf')).toBeTruthy()
    expect(view.container.textContent).not.toContain('/Users/alex/Downloads/quarterly report 2.pdf')

    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }))
    await waitFor(() => expect(window.api.ui.writeClipboardText).toHaveBeenCalledWith(raw))
    expect(nativeChatMessageCopyText(message)).toBe(raw)

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(readNativeChatComposerDraft('pane:test').text).toBe(raw)
    expect(
      queuedMessageEditableText({
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: raw }]
      })
    ).toBe(raw)
  })

  it('shows only the card with no empty prose when a message is only a file, while keeping Copy intact', async () => {
    const raw = '@"/Users/alex/Downloads/quarterly report 2.pdf"'
    const message = userMessage(raw)
    const content = deriveNativeChatRowContent(message.blocks)

    const view = render(
      <TooltipProvider>
        <NativeChatUserMessageRow
          message={message}
          markdown={content.markdown}
          prose={content.prose}
          rowRef={createRef()}
          onRefolded={() => {}}
          structuredAttachments
        />
      </TooltipProvider>
    )

    expect(screen.getByText('quarterly report 2.pdf')).toBeTruthy()
    expect(view.container.querySelector('.native-chat-markdown')).toBeNull()
    expect(view.container.textContent).not.toContain('/Users/alex/Downloads/quarterly report 2.pdf')

    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }))
    await waitFor(() => expect(window.api.ui.writeClipboardText).toHaveBeenCalledWith(raw))
  })
})
