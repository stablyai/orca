import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletion } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'

const ALICE_SESSION = 'bot-group-member-alice'
const BOB_SESSION = 'bot-group-member-bob'
const SOLO_SESSION = 'solo-chat-1'
const GROUP_WORKSPACE = 'folder:home-group-1'
const SOLO_WORKSPACE = 'folder:home-solo-1'

type TestHarness = {
  viewedTabIds: Set<string>
  activeWorkspaceId: string | null
  statusSnapshot: Map<string, AgentSessionStatusSummary>
  markUnreadCalls: unknown[]
  deliveredPayloads: unknown[]
  bots: Bot[]
  groups: BotGroup[]
  storeState: {
    settings: {
      notifications: {
        multiAgentNotificationMode: 'progress' | 'final-completion'
      }
    }
    agentStatusByPaneKey: Map<string, unknown>
    runtimeAgentOrchestrationByPaneKey: Record<string, unknown>
    remoteAgentOrchestrationByHost: Record<string, Record<string, unknown>>
    unifiedTabsByWorktree: Record<string, StructuredTab[]>
    repos: unknown[]
    folderWorkspaces: unknown[]
    worktreesByRepo: Record<string, unknown[]>
    markAgentAttentionUnread: ReturnType<typeof vi.fn>
  }
}

const harness: TestHarness = vi.hoisted((): TestHarness => ({
  viewedTabIds: new Set<string>(),
  activeWorkspaceId: null,
  statusSnapshot: new Map<string, AgentSessionStatusSummary>(),
  markUnreadCalls: [],
  deliveredPayloads: [],
  bots: [],
  groups: [],
  storeState: {
    settings: {
      notifications: {
        multiAgentNotificationMode: 'final-completion'
      }
    },
    agentStatusByPaneKey: new Map(),
    runtimeAgentOrchestrationByPaneKey: {},
    remoteAgentOrchestrationByHost: {},
    unifiedTabsByWorktree: {},
    repos: [],
    folderWorkspaces: [],
    worktreesByRepo: {},
    markAgentAttentionUnread: vi.fn((write: unknown) => {
      harness.markUnreadCalls.push(write)
    })
  }
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => harness.storeState,
    subscribe: () => () => {}
  }
}))

vi.mock('@/store/use-app-store-keys', () => ({
  subscribeAppStoreKeys: () => () => {}
}))

vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: vi.fn((payload: unknown) => {
    harness.deliveredPayloads.push(payload)
  }),
  readAgentAttentionNotificationSound: () => ({ enabled: false })
}))

vi.mock('@/lib/bot-catalog', () => ({
  readBots: () => harness.bots
}))

vi.mock('@/lib/bot-group-catalog-snapshot', () => ({
  readBotGroups: () => harness.groups
}))

vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({
    getSnapshot: () => harness.statusSnapshot
  })
}))

vi.mock('@/attention/worktree-notification-mute', () => ({
  isWorktreeNotificationDeliveryMuted: () => false
}))

vi.mock('@/components/sidebar/threads/snooze/is-snoozed-finish', () => ({
  isSnoozedFinish: () => false
}))

vi.mock('@/runtime/agent-orchestration/visible-agent-orchestration', () => ({
  canonicalOrchestrationForRow: () => undefined,
  selectVisibleAgentOrchestration: () => harness.storeState.runtimeAgentOrchestrationByPaneKey
}))

vi.mock('@/attention/notification-subject-owner', () => ({
  resolveNotificationTabOwner: () => ({ executionHostId: 'local' })
}))

vi.mock('@/attention/notification-workspace-labels', () => ({
  getNotificationWorkspaceLabels: () => ({ worktreeLabel: 'Release Crew' })
}))

vi.mock('@/runtime/native-chat/naming/structured-chat-tab-name', () => ({
  readStructuredChatTabName: () => 'Chat'
}))

vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => ({})
}))

vi.mock('./structured-attention-surface', () => ({
  createStructuredAttentionSurface: () => ({
    hasLiveSession: () => true,
    admitSurface: (subject: { surfaceKey: string }) => ({
      admitted: true as const,
      groupId: subject.surfaceKey
    }),
    isSurfaceViewed: (subject: { surfaceKey: string }) =>
      harness.viewedTabIds.has(subject.surfaceKey),
    isWorkspaceViewed: (workspaceId: string) => harness.activeWorkspaceId === workspaceId,
    isWorkspaceActive: (workspaceId: string) => harness.activeWorkspaceId === workspaceId,
    isWorkspaceMuted: () => false,
    resolveViewedSubjectKey: () => null
  })
}))

import { resetMultiAgentAttentionLedger } from '@/attention/multi-agent-attention-gate'
import { dispatchStructuredTurnCompletionAttention } from './structured-attention-dispatch'
import { observeStructuredSessionMultiAgentStatus } from './structured-attention-multi-agent'

function makeTab(id: string, worktreeId: string, sessionId: string): StructuredTab {
  return {
    id,
    groupId: 'group-tab-1',
    worktreeId,
    entityId: sessionId,
    contentType: 'agent-session',
    executionHostId: 'local',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    isPreview: false
  }
}

function makeSummary(
  sessionId: string,
  workspaceId: string,
  overrides: Partial<AgentSessionStatusSummary> = {}
): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId,
    agent: 'claude',
    status: 'idle',
    latestPrompt: '',
    updatedAt: 100,
    ...overrides
  }
}

function makeCompletion(
  sessionId: string,
  turnId: string,
  workspaceId: string,
  extra: Partial<AgentSessionTurnCompletion> = {}
): AgentSessionTurnCompletion {
  return {
    scope: { workspaceId, executionHostId: 'local', wslDistro: null, workspaceKind: 'folder' },
    sessionId,
    turnId,
    outcome: 'success',
    completedAt: 1_000,
    ...extra
  }
}

beforeEach(() => {
  resetMultiAgentAttentionLedger()
  harness.viewedTabIds.clear()
  harness.activeWorkspaceId = null
  harness.statusSnapshot.clear()
  harness.markUnreadCalls.length = 0
  harness.deliveredPayloads.length = 0
  harness.storeState.settings.notifications.multiAgentNotificationMode = 'final-completion'
  harness.storeState.runtimeAgentOrchestrationByPaneKey = {}
  harness.groups = [
    {
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      revision: 1,
      folder: 'group-release',
      folderWorkspaceId: 'home-group-1',
      createdAt: 1,
      members: [
        { botId: 'bot-alice', sessionId: ALICE_SESSION },
        { botId: 'bot-bob', sessionId: BOB_SESSION }
      ],
      replyMode: { kind: 'all' }
    }
  ]
  harness.bots = [
    {
      id: 'bot-alice',
      name: 'Alice',
      hostId: 'local',
      avatar: null,
      agent: 'claude',
      folder: 'bot-alice',
      folderWorkspaceId: 'folder-alice',
      chatSessionId: 'alice-home-chat',
      createdAt: 1,
      updatedAt: 1,
      paused: false,
      members: [],
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      slack: null,
      linear: null,
      github: null
    },
    {
      id: 'bot-bob',
      name: 'Bob',
      hostId: 'local',
      avatar: null,
      agent: 'claude',
      folder: 'bot-bob',
      folderWorkspaceId: 'folder-bob',
      chatSessionId: 'bob-home-chat',
      createdAt: 1,
      updatedAt: 1,
      paused: false,
      members: [],
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      slack: null,
      linear: null,
      github: null
    }
  ]
})

afterEach(() => {
  resetMultiAgentAttentionLedger()
})

describe('structured attention multi-agent quiet flush, live viewing recomputation, and solo deferral', () => {
  it('flushes a deferred group reply when the final sibling emits a host-marked quiet completion (quiet: true)', () => {
    const aliceTab = makeTab('tab-alice', GROUP_WORKSPACE, ALICE_SESSION)
    const bobTab = makeTab('tab-bob', GROUP_WORKSPACE, BOB_SESSION)
    harness.statusSnapshot.set(
      BOB_SESSION,
      makeSummary(BOB_SESSION, GROUP_WORKSPACE, { status: 'working', updatedAt: 100 })
    )

    // 1. Alice finishes while Bob is working -> held, no delivery or unread yet.
    dispatchStructuredTurnCompletionAttention(
      aliceTab,
      makeCompletion(ALICE_SESSION, 'turn-alice-1', GROUP_WORKSPACE, {
        lastAssistantMessage: 'Checks passed.'
      }),
      { kind: 'local' }
    )
    expect(harness.deliveredPayloads).toHaveLength(0)
    expect(harness.markUnreadCalls).toHaveLength(0)

    // 2. Bob finishes with host-marked quiet completion (`quiet: true, withoutAssistantMessage: true`) ->
    // agentSessionAttentionNews returns null, yet Alice's held reply flushes ONCE.
    harness.statusSnapshot.set(
      BOB_SESSION,
      makeSummary(BOB_SESSION, GROUP_WORKSPACE, { status: 'idle', updatedAt: 200 })
    )
    dispatchStructuredTurnCompletionAttention(
      bobTab,
      makeCompletion(BOB_SESSION, 'turn-bob-quiet', GROUP_WORKSPACE, {
        quiet: true,
        withoutAssistantMessage: true
      }),
      { kind: 'local' }
    )
    expect(harness.deliveredPayloads).toHaveLength(1)
    expect(harness.markUnreadCalls).toHaveLength(1)
  })

  it('recomputes live viewing state at deferred flush time (viewed at dispatch -> left before settle marks unread)', () => {
    const aliceTab = makeTab('tab-alice', GROUP_WORKSPACE, ALICE_SESSION)
    const bobTab = makeTab('tab-bob', GROUP_WORKSPACE, BOB_SESSION)
    harness.statusSnapshot.set(
      BOB_SESSION,
      makeSummary(BOB_SESSION, GROUP_WORKSPACE, { status: 'working', updatedAt: 100 })
    )
    // User is viewing Alice's chat when Alice's reply arrives.
    harness.viewedTabIds.add(chatPaneKey(ALICE_SESSION))
    harness.activeWorkspaceId = GROUP_WORKSPACE

    dispatchStructuredTurnCompletionAttention(
      aliceTab,
      makeCompletion(ALICE_SESSION, 'turn-alice-viewed', GROUP_WORKSPACE, {
        lastAssistantMessage: 'Part 1 done.'
      }),
      { kind: 'local' }
    )
    expect(harness.markUnreadCalls).toHaveLength(0)
    expect(harness.deliveredPayloads).toHaveLength(0)

    // User leaves the chat before Bob finishes quietly.
    harness.viewedTabIds.clear()
    harness.activeWorkspaceId = null
    harness.statusSnapshot.set(
      BOB_SESSION,
      makeSummary(BOB_SESSION, GROUP_WORKSPACE, { status: 'idle', updatedAt: 200 })
    )

    dispatchStructuredTurnCompletionAttention(
      bobTab,
      makeCompletion(BOB_SESSION, 'turn-bob-quiet-2', GROUP_WORKSPACE, {
        quiet: true,
        withoutAssistantMessage: true
      }),
      { kind: 'local' }
    )
    // Live state at flush time is NOT viewed -> marks unread and delivers with isActiveWorktree: false.
    expect(harness.markUnreadCalls).toHaveLength(1)
    expect(harness.deliveredPayloads).toHaveLength(1)
    expect(harness.deliveredPayloads[0]).toMatchObject({ isActiveWorktree: false })
  })

  it('recomputes live viewing state at deferred flush time (unviewed at dispatch -> viewing at settle skips unread)', () => {
    const aliceTab = makeTab('tab-alice', GROUP_WORKSPACE, ALICE_SESSION)
    const bobTab = makeTab('tab-bob', GROUP_WORKSPACE, BOB_SESSION)
    harness.statusSnapshot.set(
      BOB_SESSION,
      makeSummary(BOB_SESSION, GROUP_WORKSPACE, { status: 'working', updatedAt: 100 })
    )

    // Not viewed when Alice finishes.
    dispatchStructuredTurnCompletionAttention(
      aliceTab,
      makeCompletion(ALICE_SESSION, 'turn-alice-unviewed', GROUP_WORKSPACE, {
        lastAssistantMessage: 'Part 1 done.'
      }),
      { kind: 'local' }
    )
    expect(harness.markUnreadCalls).toHaveLength(0)

    // User opens the chat before Bob finishes quietly.
    harness.viewedTabIds.add(chatPaneKey(ALICE_SESSION))
    harness.activeWorkspaceId = GROUP_WORKSPACE
    harness.statusSnapshot.set(
      BOB_SESSION,
      makeSummary(BOB_SESSION, GROUP_WORKSPACE, { status: 'idle', updatedAt: 200 })
    )

    dispatchStructuredTurnCompletionAttention(
      bobTab,
      makeCompletion(BOB_SESSION, 'turn-bob-quiet-3', GROUP_WORKSPACE, {
        quiet: true,
        withoutAssistantMessage: true
      }),
      { kind: 'local' }
    )
    // Live state at flush time IS viewed -> does NOT write an unwanted unread mark.
    expect(harness.markUnreadCalls).toHaveLength(0)
    expect(harness.deliveredPayloads).toHaveLength(1)
    expect(harness.deliveredPayloads[0]).toMatchObject({ isActiveWorktree: true })
  })

  it('retains a suppressed solo completion while an agent child runs and flushes once when child work settles', () => {
    const soloTab = makeTab('tab-solo', SOLO_WORKSPACE, SOLO_SESSION)
    harness.statusSnapshot.set(
      SOLO_SESSION,
      makeSummary(SOLO_SESSION, SOLO_WORKSPACE, {
        status: 'idle',
        updatedAt: 100,
        backgroundTasks: [{ id: 'sub-agent-1', kind: 'agent', state: 'working' }]
      })
    )

    // Solo turn finishes while a live agent child is still active -> deferred, not discarded.
    dispatchStructuredTurnCompletionAttention(
      soloTab,
      makeCompletion(SOLO_SESSION, 'turn-solo-1', SOLO_WORKSPACE, {
        lastAssistantMessage: 'Delegated subtask.'
      }),
      { kind: 'local' }
    )
    expect(harness.deliveredPayloads).toHaveLength(0)
    expect(harness.markUnreadCalls).toHaveLength(0)

    // Child settles without another parent turn -> status update flushes the deferred solo completion ONCE.
    const settledSummary = makeSummary(SOLO_SESSION, SOLO_WORKSPACE, {
      status: 'idle',
      updatedAt: 200,
      backgroundTasks: []
    })
    harness.statusSnapshot.set(SOLO_SESSION, settledSummary)
    observeStructuredSessionMultiAgentStatus(SOLO_SESSION, settledSummary, harness.statusSnapshot)
    expect(harness.deliveredPayloads).toHaveLength(1)
    expect(harness.markUnreadCalls).toHaveLength(1)

    // Repeat idle update does not fire again.
    observeStructuredSessionMultiAgentStatus(SOLO_SESSION, settledSummary, harness.statusSnapshot)
    expect(harness.deliveredPayloads).toHaveLength(1)
  })
})
