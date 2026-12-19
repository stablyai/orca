// @vitest-environment happy-dom
import { useCallback, useLayoutEffect } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type * as BotGroupSessionReaderModule from './BotGroupSessionReader'
import type { BotGroupSession } from './BotGroupSessionReader'

const threadGroup: BotGroup = {
  id: 'group-1',
  name: 'Release crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: 'workspace-1',
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'bot-a', sessionId: 'main-session-a' }],
  threads: [
    {
      id: 'thread-1',
      title: 'Bug triage',
      createdAt: 2,
      members: [{ botId: 'bot-a', sessionId: 'thread-session-a' }]
    }
  ]
}

const bots: readonly Bot[] = [
  {
    id: 'bot-a',
    name: 'Release bot',
    hostId: 'local',
    folder: 'release-bot',
    folderWorkspaceId: 'w-a',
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

const LARGE_BOT_COUNT = 18
const largeBots: readonly Bot[] = Array.from({ length: LARGE_BOT_COUNT }, (_, i) => ({
  id: `large-bot-${i}`,
  name: `Bot ${i}`,
  hostId: 'local',
  folder: `bot-${i}`,
  folderWorkspaceId: `w-large-${i}`,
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
}))

const largeGroup: BotGroup = {
  id: 'large-group',
  name: 'Large crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'large-crew',
  folderWorkspaceId: 'workspace-large',
  replyMode: { kind: 'mentions' },
  members: largeBots.map((bot, i) => ({ botId: bot.id, sessionId: `large-session-${i}` })),
  threads: []
}

const readerMode = vi.hoisted(
  (): {
    mode: 'real' | 'repeat-same' | 'repeat-absent'
    captured: BotGroupSession | null
    latestSessions: ReadonlyMap<string, BotGroupSession> | null
    dockRenders: number
    sessionListeners: Map<string, (event: unknown) => void>
  } => ({
    mode: 'real',
    captured: null,
    latestSessions: null,
    dockRenders: 0,
    sessionListeners: new Map()
  })
)

const allGroups: readonly BotGroup[] = [threadGroup, largeGroup]
const allBots: readonly Bot[] = [...bots, ...largeBots]

const { startBotGroupThreadMock } = vi.hoisted(() => ({
  startBotGroupThreadMock: vi.fn(async () => {})
}))

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => 'darwin' as const
}))
vi.mock('@/lib/bot-group-catalog', () => ({
  startBotGroupThread: startBotGroupThreadMock
}))
vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => allGroups }))
vi.mock('@/lib/bot-catalog', () => ({ useBots: () => allBots }))
vi.mock('./use-bot-group-transcript', () => ({
  useBotGroupTranscript: () => ({ data: null, apply: vi.fn(), loadEarlier: vi.fn() })
}))
vi.mock('./use-bot-group-room-read', () => ({ useBotGroupRoomRead: () => {} }))
vi.mock('./BotGroupTranscriptOwner', () => ({
  BotGroupTranscriptOwner: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBotGroupFileContexts: () => new Map()
}))
vi.mock('./use-bot-group-composer-room', () => ({
  useBotGroupComposerRoom: () => ({ room: undefined, mentionNames: [], recipientId: null }),
  useBotGroupRoomNotices: () => ({ notices: [], setError: () => {} })
}))
vi.mock('./use-bot-group-composer-transport', () => ({
  useBotGroupComposerTransport: () => ({})
}))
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
  NativeChatSurface: ({
    surface,
    children
  }: {
    surface: { rootRef: { current: HTMLDivElement | null } }
    children: React.ReactNode
  }) => (
    <div
      data-testid="bot-group-surface"
      ref={(element) => {
        surface.rootRef.current = element
      }}
    >
      {children}
    </div>
  ),
  NativeChatSurfaceFindBar: () => null
}))
vi.mock('../native-chat/attachments/intake/NativeChatPaneFileDropSurface', () => ({
  NativeChatPaneFileDropSurface: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}))
vi.mock('../native-chat/NativeChatTranscriptViewport', () => ({
  NativeChatTranscriptViewport: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}))
vi.mock('../native-chat/NativeChatTranscriptColumn', () => ({
  NativeChatTranscriptColumn: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))
vi.mock('../native-chat/composer/NativeChatComposer', () => ({
  NativeChatComposer: () => null
}))
vi.mock('./BotGroupApprovalDock', () => ({
  BotGroupApprovalDock: ({ sessions }: { sessions: ReadonlyMap<string, BotGroupSession> }) => {
    readerMode.latestSessions = sessions
    readerMode.dockRenders += 1
    return null
  }
}))
vi.mock('./use-bot-group-room-links', () => ({
  useBotGroupLinkContextFor: () => () => null
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn(
    async (_target: unknown, method: string, params?: { sessionId?: string }) => {
      if (method === 'agentSession.history' && params?.sessionId) {
        return {
          ok: true,
          page: {
            sessionId: params.sessionId,
            epoch: 'epoch-0',
            fence: 0,
            direction: 'latest',
            items: [],
            removedItemIds: [],
            submissions: [],
            window: {
              oldest: null,
              newest: null,
              nextCursor: { epoch: 'epoch-0', sequence: 0 }
            },
            hasOlder: false,
            hasNewer: false
          }
        }
      }
      return { ok: false, error: 'offline' }
    }
  )
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: vi.fn(
    async (_target: unknown, params: { sessionId?: string }, onEvent: (event: unknown) => void) => {
      const sessionId = params?.sessionId
      if (sessionId) {
        readerMode.sessionListeners.set(sessionId, onEvent)
      }
      return {
        unsubscribe: () => {
          if (sessionId && readerMode.sessionListeners.get(sessionId) === onEvent) {
            readerMode.sessionListeners.delete(sessionId)
          }
        }
      }
    }
  ),
  subscribeStructuredAgentSessionStatus: vi.fn(async () => ({ unsubscribe: () => {} })),
  subscribeStructuredAgentSessionTurnCompletions: vi.fn(async () => ({ unsubscribe: () => {} }))
}))
vi.mock('@/attention/agent-subject-read-actions', () => ({
  notifyStructuredAttentionView: vi.fn(),
  sameStructuredReadTarget: () => false
}))

vi.mock('./BotGroupSessionReader', async (importOriginal) => {
  const actual = await importOriginal<typeof BotGroupSessionReaderModule>()
  function BotGroupSessionReader(
    props: React.ComponentProps<typeof actual.BotGroupSessionReader>
  ): React.JSX.Element {
    const { report } = props
    const forwardReport = useCallback(
      (sessionId: string, session: BotGroupSession | null) => {
        if (session) {
          readerMode.captured = session
        }
        report(sessionId, session)
      },
      [report]
    )
    useLayoutEffect(() => {
      if (readerMode.mode === 'repeat-same' && readerMode.captured) {
        report(props.turn.sessionId, readerMode.captured)
      } else if (readerMode.mode === 'repeat-absent') {
        report('absent-session', null)
      }
    })
    return (
      <actual.BotGroupSessionReader
        target={props.target}
        turn={props.turn}
        visible={props.visible}
        report={forwardReport}
      />
    )
  }
  return { ...actual, BotGroupSessionReader }
})

import { BotGroupChat } from './BotGroupChat'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/session/structured/read/structured-agent-session-read-owner-registry'

afterEach(() => {
  cleanup()
  readerMode.mode = 'real'
  readerMode.captured = null
  readerMode.latestSessions = null
  readerMode.dockRenders = 0
  readerMode.sessionListeners.clear()
  resetStructuredAgentSessionReadOwnersForTests()
  startBotGroupThreadMock.mockClear()
  vi.restoreAllMocks()
})

it('settles without React #185 for a thread room while loading and on repeated identical or absent session reports', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

  // 1. Real BotGroupSessionReader in a thread room while transcript data is null settles cleanly.
  readerMode.mode = 'real'
  const first = render(
    <BotGroupChat roomId="thread-1" tabId="tab-1" isVisible={false} isFocusedGroup={false} />
  )
  await waitFor(() => {
    expect(readerMode.latestSessions?.get('thread-session-a')).toBe(readerMode.captured)
  })
  expect(readerMode.captured).not.toBeNull()
  first.unmount()

  // 2. Re-reporting the same session reference on every render must bail out instead of looping.
  readerMode.mode = 'repeat-same'
  const second = render(
    <BotGroupChat roomId="thread-1" tabId="tab-1" isVisible={false} isFocusedGroup={false} />
  )
  await waitFor(() => {
    expect(readerMode.latestSessions?.get('thread-session-a')).toBe(readerMode.captured)
  })
  const sameRenders = readerMode.dockRenders
  const sameSessions = readerMode.latestSessions
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(readerMode.dockRenders).toBe(sameRenders)
  expect(readerMode.latestSessions).toBe(sameSessions)
  second.unmount()

  // 3. Re-clearing an absent session on every render must bail out instead of looping.
  readerMode.mode = 'repeat-absent'
  const third = render(
    <BotGroupChat roomId="thread-1" tabId="tab-1" isVisible={false} isFocusedGroup={false} />
  )
  await waitFor(() => {
    expect(readerMode.latestSessions?.has('absent-session')).toBe(false)
    expect(readerMode.latestSessions?.has('thread-session-a')).toBe(true)
  })
  const absentRenders = readerMode.dockRenders
  const absentSessions = readerMode.latestSessions
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(readerMode.dockRenders).toBe(absentRenders)
  expect(readerMode.latestSessions).toBe(absentSessions)
  third.unmount()

  expect(consoleError).not.toHaveBeenCalled()
})

it('does not throw React #185 when mounting a group with many bots emitting staggered SyncLane store updates', async () => {
  readerMode.mode = 'real'
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const view = render(
    <BotGroupChat roomId="large-group" tabId="tab-large" isVisible={true} isFocusedGroup={true} />
  )
  await waitFor(() => {
    expect(readerMode.sessionListeners.size).toBe(LARGE_BOT_COUNT)
  })

  // Deliver 4 rounds of staggered microtask snapshots across 18 bots (72 SyncLane commits)
  // before DefaultLane's macrotask fires. Without coalescing/startTransition in report(),
  // React 19 increments nestedUpdateCount on each SyncLane commit and throws #185 past 50.
  const entries = [...readerMode.sessionListeners.entries()]
  let chain: Promise<void> = Promise.resolve()
  for (let round = 1; round <= 4; round++) {
    for (const [sessionId, onEvent] of entries) {
      chain = chain.then(() => {
        onEvent({
          type: 'snapshot',
          sessionId,
          fence: round,
          page: {
            sessionId,
            epoch: `epoch-${round}`,
            fence: round,
            direction: 'latest',
            items: [],
            removedItemIds: [],
            submissions: [],
            window: {
              oldest: null,
              newest: null,
              nextCursor: { epoch: `epoch-${round}`, sequence: 0 }
            },
            hasOlder: false,
            hasNewer: false
          }
        })
      })
    }
  }
  await chain
  await waitFor(() => {
    expect(readerMode.latestSessions?.size).toBe(LARGE_BOT_COUNT)
    for (const member of largeGroup.members) {
      expect(readerMode.latestSessions?.get(member.sessionId)?.epoch).toBe('epoch-4')
    }
  })
  expect(consoleError).not.toHaveBeenCalled()
  view.unmount()
})

it('starts a new room thread on Cmd+Option+N only while the room is visible and focused', () => {
  const pressCmdOptionN = (surface: HTMLElement): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', {
      key: 'n',
      code: 'KeyN',
      metaKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true
    })
    // happy-dom's synthetic getModifierState reports AltGraph held unless overridden.
    Object.defineProperty(event, 'getModifierState', { value: () => false })
    act(() => {
      surface.dispatchEvent(event)
    })
    return event
  }
  const view = render(
    <BotGroupChat roomId="thread-1" tabId="tab-shortcut" isVisible isFocusedGroup />
  )
  const surface = screen.getByTestId('bot-group-surface')

  expect(pressCmdOptionN(surface).defaultPrevented).toBe(true)
  expect(startBotGroupThreadMock).toHaveBeenCalledOnce()
  expect(startBotGroupThreadMock).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'group-1', hostId: 'local' })
  )

  view.rerender(
    <BotGroupChat roomId="thread-1" tabId="tab-shortcut" isVisible isFocusedGroup={false} />
  )
  expect(pressCmdOptionN(surface).defaultPrevented).toBe(false)
  view.rerender(
    <BotGroupChat roomId="thread-1" tabId="tab-shortcut" isVisible={false} isFocusedGroup />
  )
  expect(pressCmdOptionN(surface).defaultPrevented).toBe(false)
  expect(startBotGroupThreadMock).toHaveBeenCalledOnce()
  view.unmount()
})
