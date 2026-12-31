import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { MultiAgentNotificationMode } from '#shared/notifications/notification-settings-types'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { AGENT_DONE_QUIET_MS } from '#shared/agent-status/lifecycle/agent-transitions'
import { createAgentCompletionCoordinator } from '@/components/terminal-pane/agent-completion/agent-completion-coordinator'
import {
  evaluateStructuredMultiAgentAttention,
  evaluateTerminalMultiAgentAttention,
  flushDeferredGroupAttentionIfSettled,
  recordDeferredGroupAttention,
  resetMultiAgentAttentionLedger
} from './multi-agent-attention-gate'

afterEach(() => {
  resetMultiAgentAttentionLedger()
})

const ALICE_SESSION = 'bot-group-member-alice'
const BOB_SESSION = 'bot-group-member-bob'

function makeBot(
  id: string,
  name: string,
  multiAgentMode?: Bot['notifications']['multiAgentMode']
): Pick<Bot, 'id' | 'name' | 'paused' | 'notifications'> {
  return {
    id,
    name,
    paused: false,
    notifications: {
      needsPermission: true,
      taskComplete: true,
      couldNotFinish: true,
      ...(multiAgentMode ? { multiAgentMode } : {})
    }
  }
}

function makeGroup(notificationMode?: BotGroup['notificationMode']): BotGroup {
  return {
    id: 'group-1',
    name: 'Release Crew',
    hostId: 'local',
    revision: 1,
    folder: 'group-release',
    folderWorkspaceId: 'folder-group-1',
    createdAt: 1,
    members: [
      { botId: 'bot-alice', sessionId: ALICE_SESSION },
      { botId: 'bot-bob', sessionId: BOB_SESSION }
    ],
    replyMode: { kind: 'all' },
    ...(notificationMode ? { notificationMode } : {})
  }
}

function makeStatusEntry(
  paneKey: string,
  state: AgentStatusEntry['state'],
  extra: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  const now = Date.now()
  return {
    paneKey,
    state,
    prompt: '',
    updatedAt: now,
    stateStartedAt: now,
    stateHistory: [],
    ...extra
  }
}

function makeState(options: {
  globalMode?: MultiAgentNotificationMode
  statuses?: [string, AgentStatusEntry][]
  orchestration?: Record<string, AgentStatusOrchestrationContext>
}) {
  return {
    settings: {
      notifications: {
        multiAgentNotificationMode: options.globalMode ?? 'progress'
      }
    },
    agentStatusByPaneKey: new Map<string, AgentStatusEntry>(options.statuses ?? []),
    runtimeAgentOrchestrationByPaneKey: options.orchestration ?? {}
  }
}

describe('evaluateStructuredMultiAgentAttention', () => {
  it('allows intermediate group replies in default progress mode', () => {
    const group = makeGroup()
    const bots = [makeBot('bot-alice', 'Alice'), makeBot('bot-bob', 'Bob')]
    const state = makeState({
      globalMode: 'progress',
      statuses: [[chatPaneKey(BOB_SESSION), makeStatusEntry(chatPaneKey(BOB_SESSION), 'working')]]
    })

    const decision = evaluateStructuredMultiAgentAttention({
      state,
      sessionId: ALICE_SESSION,
      paneKey: chatPaneKey(ALICE_SESSION),
      edgeType: 'completion',
      agentState: 'done',
      attentionKey: 'turn-alice-1',
      bots,
      groupRoom: { group, threadId: undefined },
      lastAssistantMessage: '@Bob please check tests'
    })
    expect(decision).toMatchObject({ shouldNotify: true, shouldMarkUnread: true })
  })

  it('suppresses intermediate group replies while a sibling is working or mentioned, then notifies once on final completion', () => {
    const group = makeGroup()
    const bots = [makeBot('bot-alice', 'Alice'), makeBot('bot-bob', 'Bob')]

    // 1. Alice finishes while Bob is still working -> suppressed.
    const workingState = makeState({
      globalMode: 'final-completion',
      statuses: [[chatPaneKey(BOB_SESSION), makeStatusEntry(chatPaneKey(BOB_SESSION), 'working')]]
    })
    expect(
      evaluateStructuredMultiAgentAttention({
        state: workingState,
        sessionId: ALICE_SESSION,
        paneKey: chatPaneKey(ALICE_SESSION),
        edgeType: 'completion',
        agentState: 'done',
        attentionKey: 'turn-alice-1',
        bots,
        groupRoom: { group, threadId: undefined },
        lastAssistantMessage: 'Part 1 done.'
      })
    ).toMatchObject({ shouldNotify: false, shouldMarkUnread: false })

    // 2. Alice mentions @Bob (before Bob's working status even arrives) -> suppressed as inter-agent reply.
    const handoffState = makeState({ globalMode: 'final-completion' })
    expect(
      evaluateStructuredMultiAgentAttention({
        state: handoffState,
        sessionId: ALICE_SESSION,
        paneKey: chatPaneKey(ALICE_SESSION),
        edgeType: 'completion',
        agentState: 'done',
        attentionKey: 'turn-alice-2',
        bots,
        groupRoom: { group, threadId: undefined },
        lastAssistantMessage: '@Bob can you verify the build?'
      })
    ).toMatchObject({ shouldNotify: false, shouldMarkUnread: false })

    // 3. Bob finishes with no remaining active sibling or mention -> notifies ONCE.
    const settledState = makeState({
      globalMode: 'final-completion',
      statuses: [
        [chatPaneKey(ALICE_SESSION), makeStatusEntry(chatPaneKey(ALICE_SESSION), 'done')],
        [chatPaneKey(BOB_SESSION), makeStatusEntry(chatPaneKey(BOB_SESSION), 'done')]
      ]
    })
    expect(
      evaluateStructuredMultiAgentAttention({
        state: settledState,
        sessionId: BOB_SESSION,
        paneKey: chatPaneKey(BOB_SESSION),
        edgeType: 'completion',
        agentState: 'done',
        attentionKey: 'turn-bob-final',
        bots,
        groupRoom: { group, threadId: undefined },
        lastAssistantMessage: 'Build verified, all green.'
      })
    ).toMatchObject({ shouldNotify: true, shouldMarkUnread: true, reason: 'final-completion' })

    // 4. Duplicate settle event with same completion key -> deduplicated.
    expect(
      evaluateStructuredMultiAgentAttention({
        state: settledState,
        sessionId: BOB_SESSION,
        paneKey: chatPaneKey(BOB_SESSION),
        edgeType: 'completion',
        agentState: 'done',
        attentionKey: 'turn-bob-final',
        bots,
        groupRoom: { group, threadId: undefined },
        lastAssistantMessage: 'Build verified, all green.'
      })
    ).toMatchObject({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'duplicate-final-completion'
    })
  })

  it('never suppresses prompt, permission, or awaitingUser turns even in final-completion mode', () => {
    const group = makeGroup('final-completion')
    const bots = [makeBot('bot-alice', 'Alice'), makeBot('bot-bob', 'Bob')]
    const state = makeState({
      globalMode: 'final-completion',
      statuses: [[chatPaneKey(BOB_SESSION), makeStatusEntry(chatPaneKey(BOB_SESSION), 'working')]]
    })

    expect(
      evaluateStructuredMultiAgentAttention({
        state,
        sessionId: ALICE_SESSION,
        paneKey: chatPaneKey(ALICE_SESSION),
        edgeType: 'prompt',
        agentState: 'blocked',
        attentionKey: 'prompt-alice-1',
        bots,
        groupRoom: { group, threadId: undefined }
      })
    ).toMatchObject({ shouldNotify: true, shouldMarkUnread: true, reason: 'needs-user-input' })

    expect(
      evaluateStructuredMultiAgentAttention({
        state,
        sessionId: ALICE_SESSION,
        paneKey: chatPaneKey(ALICE_SESSION),
        edgeType: 'completion',
        agentState: 'done',
        awaitingUser: true,
        attentionKey: 'turn-alice-question',
        bots,
        groupRoom: { group, threadId: undefined }
      })
    ).toMatchObject({ shouldNotify: true, shouldMarkUnread: true, reason: 'needs-user-input' })
  })

  it('honors per-group and per-bot overrides over global setting', () => {
    const bots = [makeBot('bot-alice', 'Alice', 'final-completion'), makeBot('bot-bob', 'Bob')]
    const progressGroup = makeGroup('progress')
    const statusSnapshot = new Map<string, Pick<AgentSessionStatusSummary, 'status'>>([
      [BOB_SESSION, { status: 'working' }]
    ])
    const state = makeState({ globalMode: 'final-completion' })

    // Per-group 'progress' overrides global 'final-completion'.
    expect(
      evaluateStructuredMultiAgentAttention({
        state,
        sessionId: ALICE_SESSION,
        paneKey: chatPaneKey(ALICE_SESSION),
        edgeType: 'completion',
        agentState: 'done',
        attentionKey: 'turn-override-group',
        bots,
        groupRoom: { group: progressGroup, threadId: undefined },
        statusSnapshot
      })
    ).toMatchObject({ shouldNotify: true, shouldMarkUnread: true, reason: 'progress-mode' })

    // Per-bot 'final-completion' overrides global 'progress' when bot has an active child worker.
    const globalProgressState = makeState({
      globalMode: 'progress',
      orchestration: {
        'worker-pane:1': {
          taskId: 't-1',
          dispatchId: 'd-1',
          dispatchStatus: 'dispatched',
          parentPaneKey: chatPaneKey('bot-alice-home')
        }
      }
    })
    expect(
      evaluateStructuredMultiAgentAttention({
        state: globalProgressState,
        sessionId: 'bot-alice-home',
        paneKey: chatPaneKey('bot-alice-home'),
        edgeType: 'completion',
        agentState: 'done',
        attentionKey: 'turn-override-bot',
        bots,
        matchedBot: bots[0],
        groupRoom: null
      })
    ).toMatchObject({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'suppressed-active-work'
    })
  })
})

describe('evaluateTerminalMultiAgentAttention', () => {
  it('suppresses coordinator intermediate completions while workers or subagents are active, notifies once on final completion, and never suppresses needs-input', () => {
    const coordPane = 'tab-coord:leaf-1'
    const activeWorkerState = makeState({
      globalMode: 'final-completion',
      orchestration: {
        'tab-worker:leaf-1': {
          taskId: 't-1',
          dispatchId: 'd-1',
          dispatchStatus: 'dispatched',
          parentPaneKey: coordPane
        }
      }
    })

    // Intermediate turn while worker is active -> suppressed.
    expect(
      evaluateTerminalMultiAgentAttention({
        state: activeWorkerState,
        paneKey: coordPane,
        turnState: 'done',
        notificationId: 'notif-1'
      })
    ).toMatchObject({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'suppressed-active-work'
    })

    // Approval/input prompt while worker is active -> NEVER suppressed.
    expect(
      evaluateTerminalMultiAgentAttention({
        state: activeWorkerState,
        paneKey: coordPane,
        turnState: 'blocked',
        notificationId: 'notif-approval'
      })
    ).toMatchObject({
      shouldNotify: true,
      shouldMarkUnread: true,
      reason: 'needs-user-input'
    })

    // All workers settled -> notifies once.
    const settledState = makeState({
      globalMode: 'final-completion',
      orchestration: {
        'tab-worker:leaf-1': {
          taskId: 't-1',
          dispatchId: 'd-1',
          dispatchStatus: 'completed',
          parentPaneKey: coordPane
        }
      }
    })
    expect(
      evaluateTerminalMultiAgentAttention({
        state: settledState,
        paneKey: coordPane,
        turnState: 'done',
        notificationId: 'notif-final'
      })
    ).toMatchObject({
      shouldNotify: true,
      shouldMarkUnread: true,
      reason: 'final-completion'
    })

    // Duplicate settle with same notificationId -> deduplicated.
    expect(
      evaluateTerminalMultiAgentAttention({
        state: settledState,
        paneKey: coordPane,
        turnState: 'done',
        notificationId: 'notif-final'
      })
    ).toMatchObject({
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'duplicate-final-completion'
    })
  })
})

describe('deferred quiet-sibling flush and hook-lane stamped-tail suppression', () => {
  it('flushes a deferred real reply once when the last sibling finishes quietly', () => {
    const group = makeGroup('final-completion')
    const bots = [makeBot('bot-alice', 'Alice'), makeBot('bot-bob', 'Bob')]
    const flush = vi.fn()
    recordDeferredGroupAttention({ group, threadId: undefined }, flush)

    // Still working -> does not flush yet.
    flushDeferredGroupAttentionIfSettled({
      state: makeState({
        globalMode: 'final-completion',
        statuses: [
          [chatPaneKey(ALICE_SESSION), makeStatusEntry(chatPaneKey(ALICE_SESSION), 'working')]
        ]
      }),
      groupRoom: { group, threadId: undefined },
      sessionId: BOB_SESSION,
      bots,
      attentionKey: 'quiet-bob-1'
    })
    expect(flush).not.toHaveBeenCalled()

    // Settled -> flushes once, and a repeat settle does not fire again.
    const settled = makeState({ globalMode: 'final-completion' })
    flushDeferredGroupAttentionIfSettled({
      state: settled,
      groupRoom: { group, threadId: undefined },
      sessionId: BOB_SESSION,
      bots,
      attentionKey: 'quiet-bob-2'
    })
    flushDeferredGroupAttentionIfSettled({
      state: settled,
      groupRoom: { group, threadId: undefined },
      sessionId: BOB_SESSION,
      bots,
      attentionKey: 'quiet-bob-2'
    })
    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('defers stamped-tail subtask completions in final-completion mode until final done arrives', () => {
    vi.useFakeTimers()
    try {
      const runScenario = (suppressIntermediate: boolean) => {
        const dispatched: string[] = []
        const coordinator = createAgentCompletionCoordinator({
          paneKey: `tab-subtask-${suppressIntermediate ? 'final' : 'progress'}:leaf-1`,
          statusLane: 'hook',
          getPtyId: () => 'pty-1',
          usesHookTurnEnds: () => true,
          inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
          dispatchCompletion: (_title, meta) => {
            dispatched.push(meta?.agentStatus?.state ?? 'done')
          },
          isLive: () => true,
          suppressIntermediateSubtaskCompletion: () => suppressIntermediate
        })
        coordinator.observeHookStatus({
          state: 'working',
          prompt: 'Run subtasks',
          agentType: 'claude',
          stateStartedAt: 1_000
        })
        // Lead turn finished while background subtasks keep the pane working.
        coordinator.observeHookStatus({
          state: 'working',
          prompt: 'Run subtasks',
          agentType: 'claude',
          stateStartedAt: 1_000,
          turnCompletedAt: 2_000
        })
        vi.advanceTimersByTime(AGENT_DONE_QUIET_MS + 100)
        const afterIntermediate = [...dispatched]
        // All background subtasks settle -> final done.
        coordinator.observeHookStatus({
          state: 'done',
          prompt: 'Run subtasks',
          agentType: 'claude',
          stateStartedAt: 3_000,
          turnCompletedAt: 2_000,
          turnEndedAt: 3_000,
          turnEndDisposition: 'identified',
          mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 3_000 }
        })
        vi.advanceTimersByTime(AGENT_DONE_QUIET_MS + 100)
        coordinator.dispose()
        return { afterIntermediate, afterFinal: dispatched }
      }

      const progress = runScenario(false)
      expect(progress.afterIntermediate).toHaveLength(1)
      expect(progress.afterFinal).toHaveLength(1)

      const finalOnly = runScenario(true)
      expect(finalOnly.afterIntermediate).toHaveLength(0)
      expect(finalOnly.afterFinal).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
