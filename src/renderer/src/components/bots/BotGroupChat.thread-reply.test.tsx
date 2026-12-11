// @vitest-environment happy-dom
import { forwardRef, useImperativeHandle } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as BotCatalogModule from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type {
  BotGroup,
  BotGroupDisplayPlacement,
  BotGroupMessage
} from '../../../../shared/bots/bot-group'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../native-chat/drafts/native-chat-composer-draft-store'

const GROUP_ID = 'group-e2e'
const SCOPE_KEY = `bot-group:${GROUP_ID}`

const testGroup: BotGroup = {
  id: GROUP_ID,
  name: 'Release Engineering',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'release-engineering',
  folderWorkspaceId: 'workspace-e2e',
  replyMode: { kind: 'mentions' },
  members: [
    { botId: 'bot-release', sessionId: 'bot-group-member-release' },
    { botId: 'bot-reviewer', sessionId: 'bot-group-member-reviewer' }
  ]
}

const testBots: readonly Bot[] = [
  {
    id: 'bot-release',
    name: 'Release Bot',
    hostId: 'local',
    folder: 'release-bot',
    folderWorkspaceId: 'w-release',
    agent: 'claude',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'bot-reviewer',
    name: 'Code Reviewer',
    hostId: 'local',
    folder: 'code-reviewer',
    folderWorkspaceId: 'w-reviewer',
    agent: 'codex',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
]

const harness = vi.hoisted(
  (): {
    messages: BotGroupMessage[]
    sentPayloads: {
      text: string
      displayPlacement?: BotGroupDisplayPlacement
      images?: string[]
    }[]
    composerFocused: number
  } => ({
    messages: [],
    sentPayloads: [],
    composerFocused: 0
  })
)

vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [testGroup] }))
vi.mock('@/lib/bot-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof BotCatalogModule>()
  return { ...actual, useBots: () => testBots }
})
vi.mock('@/lib/bot-group-rpc', () => ({
  callBotGroupRpc: vi.fn(async (_ref, method: string) => {
    if (method === 'bots.groups.read') {
      return {
        group: testGroup,
        messages: harness.messages.map((message) => ({ ...message })),
        replies: [],
        hasEarlier: false
      }
    }
    throw new Error(`Unexpected group rpc: ${method}`)
  })
}))
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  botTarget: () => ({ kind: 'local' }),
  callBotRpc: vi.fn(
    async (
      _group: BotGroup,
      method: string,
      params: {
        messageId: string
        text: string
        displayPlacement?: BotGroupDisplayPlacement
        images?: string[]
      }
    ) => {
      if (method === 'bots.groups.send') {
        harness.sentPayloads.push({
          text: params.text,
          displayPlacement: params.displayPlacement,
          images: params.images
        })
        const nextSequence = (harness.messages.at(-1)?.sequence ?? 0) + 1
        const persisted: BotGroupMessage = {
          id: params.messageId,
          sequence: nextSequence,
          groupId: GROUP_ID,
          createdAt: 1_700_000_000_000 + nextSequence * 60_000,
          text: params.text,
          author: { kind: 'owner' },
          turns: [],
          ...(params.displayPlacement ? { displayPlacement: params.displayPlacement } : {}),
          ...(params.images?.length
            ? {
                images: params.images.map((path, index) => ({
                  path,
                  name: `attachment-${index + 1}.png`,
                  bytes: 128
                }))
              }
            : {})
        }
        harness.messages = [...harness.messages, persisted]
        return { message: persisted }
      }
      throw new Error(`Unexpected rpc: ${method}`)
    }
  )
}))
vi.mock('@/lib/bots-changed-window-event', () => ({
  onBotsChanged: () => () => {}
}))
vi.mock('./use-bot-group-room-read', () => ({ useBotGroupRoomRead: () => {} }))
vi.mock('./BotGroupSessionReader', () => ({ BotGroupSessionReader: () => null }))
vi.mock('./BotGroupTranscriptOwner', () => ({
  BotGroupTranscriptOwner: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBotGroupFileContexts: () => new Map()
}))
vi.mock('./use-bot-group-room-links', () => ({
  useBotGroupLinkContextFor: () => () => null
}))
vi.mock('./BotGroupApprovalDock', () => ({ BotGroupApprovalDock: () => null }))
vi.mock('./use-bot-transcript-follow', () => ({
  useBotTranscriptFollow: () => ({
    transcriptRef: { current: null },
    scrollRef: { current: null },
    contentRef: { current: null },
    scrollerProps: {},
    toolRunScroll: {},
    forwardedGesture: {},
    showJump: false,
    jumpToLatest: vi.fn(),
    scrollMessageToTop: vi.fn()
  })
}))
vi.mock('../native-chat/use-native-chat-surface', () => ({
  useNativeChatSurface: () => ({
    onLinkClick: vi.fn(),
    requestLinkActions: vi.fn(),
    rootRef: { current: null }
  })
}))
vi.mock('../native-chat/NativeChatSurface', () => ({
  NativeChatSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  NativeChatSurfaceFindBar: () => null
}))
vi.mock('../native-chat/attachments/intake/NativeChatPaneFileDropSurface', () => ({
  NativeChatPaneFileDropSurface: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}))
vi.mock('../native-chat/NativeChatTranscriptViewport', () => ({
  NativeChatTranscriptViewport: ({
    children,
    overlays
  }: {
    children: React.ReactNode
    overlays?: React.ReactNode
  }) => (
    <div>
      {overlays}
      {children}
    </div>
  )
}))
vi.mock('../native-chat/NativeChatTranscriptColumn', () => ({
  NativeChatTranscriptColumn: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))
vi.mock('../native-chat/composer/NativeChatComposer', () => ({
  NativeChatComposer: forwardRef<
    NativeChatComposerHandle,
    {
      draftScopeKey: string
      structuredTransport: NativeChatStructuredComposerTransport
    }
  >(function MockUnifiedBottomComposer({ draftScopeKey, structuredTransport }, ref) {
    useImperativeHandle(ref, () => ({
      insertAgentReferences: () => false,
      focus: () => {
        harness.composerFocused += 1
        return true
      },
      insertTypedText: () => false,
      acceptsText: () => true,
      appendText: () => {},
      handlePasteEvent: () => {},
      pasteFromClipboard: () => {},
      contains: () => false
    }))
    return (
      <div data-unified-bottom-composer="">
        <button
          type="button"
          onClick={() => {
            const draft = readNativeChatComposerDraft(draftScopeKey)
            void structuredTransport.send(
              draft.text,
              draft.images.map((image) => ({
                id: image.id,
                path: image.path
              }))
            )
          }}
        >
          Send message
        </button>
      </div>
    )
  })
}))

import { BotGroupChat } from './BotGroupChat'

function seedInitialMessages(): BotGroupMessage[] {
  return [
    {
      id: 'msg-shared',
      sequence: 1,
      groupId: GROUP_ID,
      createdAt: 1_700_000_000_000,
      text: '@Release Bot @Code Reviewer Can we cut the v2.4 release candidate today?',
      author: { kind: 'owner' },
      turns: [
        {
          operationId: 'op-1',
          botId: 'bot-release',
          botName: 'Release Bot',
          avatar: null,
          agent: 'claude',
          sessionId: 'bot-group-member-release',
          reply: 'CI is green and builds are staged.',
          outcome: 'success',
          durationMs: 2100
        },
        {
          operationId: 'op-2',
          botId: 'bot-reviewer',
          botName: 'Code Reviewer',
          avatar: null,
          agent: 'codex',
          sessionId: 'bot-group-member-reviewer',
          reply: 'One blocker left: index backfill write lock needs chunking.',
          outcome: 'success',
          durationMs: 3200
        }
      ]
    }
  ]
}

beforeEach(() => {
  harness.messages = seedInitialMessages()
  harness.sentPayloads = []
  harness.composerFocused = 0
  updateNativeChatComposerDraft(SCOPE_KEY, { text: '', images: [] }, 'immediate')
})

afterEach(() => {
  cleanup()
  updateNativeChatComposerDraft(SCOPE_KEY, { text: '', images: [] }, 'immediate')
  vi.clearAllMocks()
})

describe('BotGroupChat single bottom composer turn-level reply flow', () => {
  it('targets the second bot answer through the bottom composer, preserves drafts/attachments/mentions, and persists under that turn across reload', async () => {
    const view = render(
      <TooltipProvider>
        <BotGroupChat roomId={GROUP_ID} tabId="tab-e2e" isVisible isFocusedGroup />
      </TooltipProvider>
    )

    // Wait for transcript to load from bots.groups.read.
    await waitFor(() => {
      expect(view.container.querySelector('[data-thread-node-id="turn:op-2"]')).not.toBeNull()
    })

    // Single unified bottom composer only — zero inline reply composers or UI correction buttons.
    expect(view.container.querySelectorAll('[data-unified-bottom-composer]')).toHaveLength(1)
    expect(view.container.querySelectorAll('textarea')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /move|split|detach/i })).toBeNull()

    // Seed an existing draft with user text and an attached image before clicking Reply.
    updateNativeChatComposerDraft(
      SCOPE_KEY,
      {
        text: 'please confirm the rollback lock behavior',
        images: [
          {
            id: 'img-1',
            path: '/tmp/lock-trace.png'
          }
        ]
      },
      'immediate'
    )

    // Click Reply on the 2nd bot answer (Code Reviewer / op-2).
    const secondTurnEl = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-2"]'
    )!
    fireEvent.click(
      within(secondTurnEl).getByRole('button', {
        name: /Reply to Code Reviewer/i
      })
    )

    // Bottom composer focuses, reply banner shows exact turn target, draft text & image survive.
    expect(harness.composerFocused).toBe(1)
    const banner = view.container.querySelector('[data-bot-group-reply-banner]')
    expect(banner).not.toBeNull()
    expect(banner?.getAttribute('data-reply-message-id')).toBe('msg-shared')
    expect(banner?.getAttribute('data-reply-operation-id')).toBe('op-2')
    expect(banner?.textContent).toContain('Replying to Code Reviewer')

    const draftAfterFirstClick = readNativeChatComposerDraft(SCOPE_KEY)
    expect(draftAfterFirstClick.text).toBe(
      '@Code Reviewer please confirm the rollback lock behavior'
    )
    expect(draftAfterFirstClick.images.map((image) => image.path)).toEqual(['/tmp/lock-trace.png'])

    // Explicit multi-bot mentions in the draft are preserved without clobbering when clicking Reply again.
    updateNativeChatComposerDraft(
      SCOPE_KEY,
      { text: '@Release Bot @Code Reviewer confirm rollback lock and tag timing' },
      'immediate'
    )
    fireEvent.click(
      within(secondTurnEl).getByRole('button', {
        name: /Reply to Code Reviewer/i
      })
    )
    expect(readNativeChatComposerDraft(SCOPE_KEY).text).toBe(
      '@Release Bot @Code Reviewer confirm rollback lock and tag timing'
    )

    // Submit through the single bottom composer.
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    await waitFor(() => {
      expect(harness.sentPayloads).toHaveLength(1)
    })

    expect(harness.sentPayloads[0]).toEqual({
      text: '@Release Bot @Code Reviewer confirm rollback lock and tag timing',
      displayPlacement: {
        kind: 'attach',
        messageId: 'msg-shared',
        operationId: 'op-2'
      },
      images: ['/tmp/lock-trace.png']
    })

    // Banner clears and the new reply renders directly beneath the 2nd bot turn (not the 1st turn).
    await waitFor(() => {
      expect(view.container.querySelector('[data-bot-group-reply-banner]')).toBeNull()
      const updatedSecondTurn = view.container.querySelector('[data-thread-node-id="turn:op-2"]')!
      expect(updatedSecondTurn.textContent).toContain('confirm rollback lock and tag timing')
    })
    const firstTurnEl = view.container.querySelector('[data-thread-node-id="turn:op-1"]')!
    expect(firstTurnEl.textContent).not.toContain('confirm rollback lock and tag timing')

    // Simulate reload: unmount and mount a fresh BotGroupChat reading persisted room state.
    view.unmount()
    const reloaded = render(
      <TooltipProvider>
        <BotGroupChat roomId={GROUP_ID} tabId="tab-e2e" isVisible isFocusedGroup />
      </TooltipProvider>
    )

    await waitFor(() => {
      const reloadedSecondTurn = reloaded.container.querySelector(
        '[data-thread-node-id="turn:op-2"]'
      )
      expect(reloadedSecondTurn).not.toBeNull()
      expect(reloadedSecondTurn?.textContent).toContain('confirm rollback lock and tag timing')
    })

    const reloadedFirstTurn = reloaded.container.querySelector('[data-thread-node-id="turn:op-1"]')!
    expect(reloadedFirstTurn.textContent).not.toContain('confirm rollback lock and tag timing')
    expect(reloaded.container.querySelectorAll('[data-thread-root]')).toHaveLength(1)
  })
})
