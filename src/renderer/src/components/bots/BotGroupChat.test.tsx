// @vitest-environment happy-dom
import { useCallback, useLayoutEffect } from 'react'
import { cleanup, render } from '@testing-library/react'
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

const readerMode = vi.hoisted(
  (): {
    mode: 'real' | 'repeat-same' | 'repeat-absent'
    captured: BotGroupSession | null
  } => ({
    mode: 'real',
    captured: null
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
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn(async () => ({ ok: false, error: 'offline' }))
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: vi.fn(async () => ({ unsubscribe: () => {} })),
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
  resetStructuredAgentSessionReadOwnersForTests()
  vi.restoreAllMocks()
})

it('settles without React #185 for a thread room while loading and on repeated identical or absent session reports', () => {
  // 1. Real BotGroupSessionReader in a thread room while transcript data is null settles cleanly.
  readerMode.mode = 'real'
  const first = render(
    <BotGroupChat roomId="thread-1" tabId="tab-1" isVisible={false} isFocusedGroup={false} />
  )
  expect(readerMode.captured).not.toBeNull()
  first.unmount()

  // 2. Re-reporting the same session reference on every render must bail out instead of looping.
  readerMode.mode = 'repeat-same'
  const second = render(
    <BotGroupChat roomId="thread-1" tabId="tab-1" isVisible={false} isFocusedGroup={false} />
  )
  second.unmount()

  // 3. Re-clearing an absent session on every render must bail out instead of looping.
  readerMode.mode = 'repeat-absent'
  const third = render(
    <BotGroupChat roomId="thread-1" tabId="tab-1" isVisible={false} isFocusedGroup={false} />
  )
  third.unmount()
})
