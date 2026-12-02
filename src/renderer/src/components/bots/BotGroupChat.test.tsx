// @vitest-environment happy-dom
import { memo, Profiler, useEffect } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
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
      name: 'Bug triage',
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

const readerBridge = vi.hoisted(
  (): {
    report: ((sessionId: string, session: BotGroupSession | null) => void) | null
    lastSession: BotGroupSession | null
    renderCount: number
  } => ({
    report: null,
    lastSession: null,
    renderCount: 0
  })
)

vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [threadGroup] }))
vi.mock('@/lib/bot-catalog', () => ({ useBots: () => bots }))
vi.mock('./use-bot-group-transcript', () => ({
  useBotGroupTranscript: () => ({ data: null, apply: vi.fn(), loadEarlier: vi.fn() })
}))
vi.mock('./use-bot-group-room-read', () => ({ useBotGroupRoomRead: () => {} }))
vi.mock('./BotGroupTranscriptOwner', () => ({
  BotGroupTranscriptOwner: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBotGroupFileContexts: () => new Map()
}))
vi.mock('./use-bot-group-composer-room', () => ({
  useBotGroupComposerRoom: () => ({ room: undefined, mentionNames: [], recipientId: null })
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
  NativeChatSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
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
  BotGroupApprovalDock: () => null
}))
vi.mock('./use-bot-group-room-links', () => ({
  useBotGroupLinkContextFor: () => () => null
}))
const createMockSession = (): BotGroupSession =>
  ({ isWorking: false }) as unknown as BotGroupSession

// Mirrors real BotGroupSessionReader: memoized on props, but builds a fresh session object on
// every render (because useStructuredAgentSession returns a fresh object literal) and reports it.
vi.mock('./BotGroupSessionReader', () => ({
  BotGroupSessionReader: memo(function MockBotGroupSessionReader({
    turn,
    report
  }: {
    turn: { sessionId: string }
    report: (sessionId: string, session: BotGroupSession | null) => void
  }): null {
    readerBridge.renderCount += 1
    readerBridge.report = report
    const session = createMockSession()
    readerBridge.lastSession = session
    useEffect(() => {
      report(turn.sessionId, session)
    }, [turn.sessionId, report, session])
    useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
    return null
  })
}))

import { BotGroupChat } from './BotGroupChat'

afterEach(() => {
  cleanup()
  readerBridge.report = null
  readerBridge.lastSession = null
  readerBridge.renderCount = 0
  vi.restoreAllMocks()
})

it('does not loop into React #185 for a bot group thread room while transcript data is loading, and ignores no-op session reports', () => {
  let commits = 0

  render(
    <Profiler
      id="bot-group-chat"
      onRender={() => {
        commits += 1
      }}
    >
      <BotGroupChat roomId="thread-1" tabId="tab-1" isVisible={false} isFocusedGroup={false} />
    </Profiler>
  )

  expect(readerBridge.renderCount).toBe(1)
  const settledCommits = commits
  expect(settledCommits).toBeLessThanOrEqual(3)

  // Re-reporting the same session reference or clearing an absent session must bail out instead of
  // allocating a fresh Map on every call.
  act(() => {
    readerBridge.report?.('thread-session-a', readerBridge.lastSession)
    readerBridge.report?.('absent-session', null)
  })
  const afterFirstNoop = commits
  for (let i = 0; i < 5; i += 1) {
    act(() => {
      readerBridge.report?.('thread-session-a', readerBridge.lastSession)
      readerBridge.report?.('absent-session', null)
    })
  }
  expect(commits).toBe(afterFirstNoop)
})
