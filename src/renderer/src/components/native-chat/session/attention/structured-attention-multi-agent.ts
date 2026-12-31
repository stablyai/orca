import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import {
  agentSessionAttentionKey,
  type AgentSessionAttentionEdge
} from '#shared/agent-session/view/agent-session-attention'
import type { AgentSessionTurnCompletion } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { findBotGroupRoomOfSession, isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { hasActiveChildWork } from '#shared/notifications/multi-agent-notification-policy'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  evaluateStructuredMultiAgentAttention,
  flushDeferredGroupAttentionIfSettled,
  flushDeferredSoloAttentionIfSettled,
  groupScopeKey,
  hasDeferredMultiAgentAttention,
  listDeferredSoloPaneKeys,
  noteMultiAgentActiveWork,
  paneScopeKey,
  recordDeferredGroupAttention,
  recordDeferredSoloAttention,
  type GroupRoomRef
} from '@/attention/multi-agent-attention-gate'
import { readBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { selectVisibleAgentOrchestration } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'

const SOLO_SETTLEMENT_STORE_KEYS = [
  'agentStatusByPaneKey',
  'runtimeAgentOrchestrationByPaneKey',
  'remoteAgentOrchestrationByHost'
] as const

let stopSoloStoreWatcher: (() => void) | null = null

export function findGroupRoomForSession(sessionId: string): GroupRoomRef | null {
  return isBotGroupMemberSession(sessionId)
    ? findBotGroupRoomOfSession(readBotGroups(), sessionId)
    : null
}

function syncSoloStoreWatcher(): void {
  const pendingPanes = listDeferredSoloPaneKeys()
  if (pendingPanes.length === 0) {
    stopSoloStoreWatcher?.()
    stopSoloStoreWatcher = null
    return
  }
  if (stopSoloStoreWatcher) {
    return
  }
  stopSoloStoreWatcher = subscribeAppStoreKeys(SOLO_SETTLEMENT_STORE_KEYS, () => {
    const state = useAppStore.getState()
    const panes = listDeferredSoloPaneKeys()
    if (panes.length === 0) {
      syncSoloStoreWatcher()
      return
    }
    const orchestrationContexts = selectVisibleAgentOrchestration(state)
    const now = Date.now()
    for (const paneKey of panes) {
      flushDeferredSoloAttentionIfSettled({
        state,
        paneKey,
        attentionKey: `solo-settled:${paneKey}:${now}`,
        orchestrationContexts
      })
    }
    syncSoloStoreWatcher()
  })
}

/** Flush deferred group or solo attention on a quiet completion (including host-marked `quiet: true`). */
export function flushQuietStructuredCompletionDeferredAttention(
  completion: AgentSessionTurnCompletion,
  subscriptionTarget: RuntimeClientTarget | undefined
): void {
  const state = useAppStore.getState()
  const statusSnapshot = subscriptionTarget
    ? getStructuredAgentSessionStatusFeed(subscriptionTarget).getSnapshot()
    : undefined
  const summary = statusSnapshot?.get(completion.sessionId)
  const orchestrationContexts = selectVisibleAgentOrchestration(state)
  const groupRoom = findGroupRoomForSession(completion.sessionId)
  const attentionKey = agentSessionAttentionKey({ type: 'completion', completion })
  if (groupRoom) {
    flushDeferredGroupAttentionIfSettled({
      state,
      groupRoom,
      sessionId: completion.sessionId,
      bots: readBots(),
      attentionKey,
      personSentAt: summary?.personSentAt,
      statusSnapshot,
      orchestrationContexts
    })
    return
  }
  flushDeferredSoloAttentionIfSettled({
    state,
    paneKey: chatPaneKey(completion.sessionId),
    attentionKey,
    statusSummary: summary,
    orchestrationContexts
  })
  syncSoloStoreWatcher()
}

/** Track live discussion/subtask cycles and flush deferred attention when status settles to idle. */
export function observeStructuredSessionMultiAgentStatus(
  sessionId: string,
  summary: AgentSessionStatusSummary | undefined,
  statusSnapshot: ReadonlyMap<string, AgentSessionStatusSummary>
): void {
  if (!summary) {
    return
  }
  const groupRoom = findGroupRoomForSession(sessionId)
  const paneKey = chatPaneKey(sessionId)
  const scopeKey = groupRoom ? groupScopeKey(groupRoom) : paneScopeKey(paneKey)
  if (
    summary.status === 'working' ||
    hasActiveChildWork(summary.children, undefined, summary.backgroundTasks)
  ) {
    noteMultiAgentActiveWork(scopeKey)
    return
  }
  if (!hasDeferredMultiAgentAttention(scopeKey)) {
    return
  }
  const state = useAppStore.getState()
  const orchestrationContexts = selectVisibleAgentOrchestration(state)
  const attentionKey = `status-idle:${sessionId}:${summary.updatedAt}`
  if (groupRoom) {
    flushDeferredGroupAttentionIfSettled({
      state,
      groupRoom,
      sessionId,
      bots: readBots(),
      attentionKey,
      personSentAt: summary.personSentAt,
      statusSnapshot,
      orchestrationContexts
    })
    return
  }
  flushDeferredSoloAttentionIfSettled({
    state,
    paneKey,
    attentionKey,
    statusSummary: summary,
    orchestrationContexts
  })
  syncSoloStoreWatcher()
}

export function deliverOrHoldStructuredMultiAgentAttention(args: {
  state: ReturnType<typeof useAppStore.getState>
  sessionId: string
  paneKey: string
  edge: AgentSessionAttentionEdge
  agentState: 'blocked' | 'done'
  outcome?: AgentSessionTurnCompletion['outcome']
  attentionKey: string
  bots: ReturnType<typeof readBots>
  matchedBot: ReturnType<typeof findBotByWorkspace>
  groupRoom: GroupRoomRef | null
  lastAssistantMessage: string | undefined
  statusSummary: AgentSessionStatusSummary | undefined
  statusSnapshot: ReadonlyMap<string, AgentSessionStatusSummary> | undefined
  deliverImmediate: () => void
  deliverDeferredFresh: () => void
}): void {
  const decision = evaluateStructuredMultiAgentAttention({
    state: args.state,
    sessionId: args.sessionId,
    paneKey: args.paneKey,
    edgeType: args.edge.type,
    agentState: args.agentState,
    outcome: args.outcome,
    awaitingUser: args.edge.type === 'completion' ? args.edge.completion.awaitingUser : undefined,
    attentionKey: args.attentionKey,
    bots: args.bots,
    matchedBot: args.matchedBot,
    groupRoom: args.groupRoom,
    lastAssistantMessage: args.lastAssistantMessage,
    statusSummary: args.statusSummary,
    statusSnapshot: args.statusSnapshot,
    orchestrationContexts: selectVisibleAgentOrchestration(args.state)
  })
  if (!decision.shouldNotify && !decision.shouldMarkUnread) {
    if (decision.reason !== 'duplicate-final-completion') {
      if (args.groupRoom) {
        recordDeferredGroupAttention(args.groupRoom, args.deliverDeferredFresh)
      } else {
        recordDeferredSoloAttention(args.paneKey, args.deliverDeferredFresh)
        syncSoloStoreWatcher()
      }
    }
    return
  }
  args.deliverImmediate()
}
