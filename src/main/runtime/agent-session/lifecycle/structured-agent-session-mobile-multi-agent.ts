import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionAttentionKey,
  agentSessionQuestionAttentionKey,
  type AgentSessionAttentionEdge,
  type agentSessionAttentionNews
} from '#shared/agent-session/view/agent-session-attention'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import {
  classifyMultiAgentNotificationEvent,
  createFinalCompletionLedger,
  hasActiveChildWork,
  resolveEffectiveMultiAgentNotificationMode,
  resolveMultiAgentNotificationDecision
} from '#shared/notifications/multi-agent-notification-policy'
import type {
  MultiAgentNotificationModeOverride,
  NotificationSettings
} from '#shared/notifications/notification-settings-types'
import type { BotGroupRoomOfSession } from './structured-agent-session-mobile-attention'

export type PendingMobileCompletion = {
  edge: AgentSessionAttentionEdge
  news: NonNullable<ReturnType<typeof agentSessionAttentionNews>>
  summary: AgentSessionStatusSummary | undefined
  scope: AgentSessionExecutionLocation
  sessionId: string
  paneKey: string
  groupRoom: BotGroupRoomOfSession | null
  isBotSession: boolean
  lastAssistantMessage: string | undefined
}

type MobileMultiAgentGateDeps = {
  readNotificationSettings: () => NotificationSettings | undefined
  readBotGroupRoom?: (sessionId: string) => BotGroupRoomOfSession | null
  readBotNotificationMode?: (workspaceId: string) => MultiAgentNotificationModeOverride | undefined
  hasActiveMultiAgentWork?: (args: {
    sessionId: string
    scope: AgentSessionExecutionLocation
    groupRoom: BotGroupRoomOfSession | null
    lastAssistantMessage?: string
  }) => boolean
  onMultiAgentSessionIdle?: (sessionId: string) => void
  canStillDispatch: (pending: PendingMobileCompletion) => boolean
  dispatchPayload: (pending: PendingMobileCompletion) => void
}

function mobileScopeKey(groupRoom: BotGroupRoomOfSession | null, sessionId: string): string {
  return groupRoom
    ? `bot-group:${groupRoom.group.id}:${groupRoom.threadId ?? 'main'}`
    : `session:${sessionId}`
}

function readGroupRoomSafe(
  deps: Pick<MobileMultiAgentGateDeps, 'readBotGroupRoom'>,
  sessionId: string
): BotGroupRoomOfSession | null {
  if (!isBotGroupMemberSession(sessionId)) {
    return null
  }
  try {
    return deps.readBotGroupRoom?.(sessionId) ?? null
  } catch {
    return null
  }
}

export function createMobileMultiAgentAttentionGate(deps: MobileMultiAgentGateDeps) {
  const ledger = createFinalCompletionLedger<PendingMobileCompletion>()

  const flushScopeIfSettled = (args: {
    scopeKey: string
    sessionId: string
    scope: AgentSessionExecutionLocation
    groupRoom: BotGroupRoomOfSession | null
    summary?: AgentSessionStatusSummary
    completionKey: string
  }): void => {
    if (!ledger.hasDeferred(args.scopeKey)) {
      return
    }
    const hasActiveWork =
      hasActiveChildWork(args.summary?.children, undefined, args.summary?.backgroundTasks) ||
      deps.hasActiveMultiAgentWork?.({
        sessionId: args.sessionId,
        scope: args.scope,
        groupRoom: args.groupRoom
      }) === true
    if (hasActiveWork) {
      return
    }
    const pending = ledger.takeDeferredCompletion(args.scopeKey)
    if (!pending) {
      return
    }
    const personSentAt = args.summary?.personSentAt ?? pending.summary?.personSentAt
    if (
      !ledger.claimFinalCompletion(args.scopeKey, args.completionKey, {
        markCycleSettled: args.groupRoom !== null,
        personSentAt
      })
    ) {
      return
    }
    if (deps.canStillDispatch(pending)) {
      deps.dispatchPayload(pending)
    }
  }

  return {
    /** Decides whether an admitted mobile attention payload dispatches now, defers until settlement, or drops as duplicate. */
    admit(
      pending: PendingMobileCompletion,
      settings: NotificationSettings | undefined,
      questionId: string | undefined
    ): 'deliver' | 'defer' | 'duplicate' {
      const isNeedsUserInput =
        Boolean(questionId) ||
        pending.edge.type === 'prompt' ||
        pending.news.agentState === 'blocked' ||
        (pending.edge.type === 'completion' && pending.edge.completion.awaitingUser === true)
      const isFailure =
        pending.edge.type === 'completion' && pending.edge.completion.outcome === 'failure'
      if (isNeedsUserInput || isFailure) {
        return 'deliver'
      }
      const effectiveMode = resolveEffectiveMultiAgentNotificationMode({
        globalMode: settings?.multiAgentNotificationMode,
        groupOverride: pending.groupRoom?.group.notificationMode,
        botOverride: deps.readBotNotificationMode?.(pending.scope.workspaceId)
      })
      if (effectiveMode === 'progress') {
        return 'deliver'
      }
      const scopeKey = mobileScopeKey(pending.groupRoom, pending.sessionId)
      const hasActiveWork =
        hasActiveChildWork(
          pending.summary?.children,
          undefined,
          pending.summary?.backgroundTasks
        ) ||
        deps.hasActiveMultiAgentWork?.({
          sessionId: pending.sessionId,
          scope: pending.scope,
          groupRoom: pending.groupRoom,
          lastAssistantMessage: pending.lastAssistantMessage
        }) === true
      const eventKind = classifyMultiAgentNotificationEvent({
        isNeedsUserInput: false,
        isFailure: false,
        isIntermediateSubtaskTurn: !pending.groupRoom && hasActiveWork,
        isInterAgentReply: Boolean(pending.groupRoom && hasActiveWork)
      })
      if (hasActiveWork) {
        ledger.noteActiveWork(scopeKey)
        ledger.recordDeferredCompletion(scopeKey, pending)
        return 'defer'
      }
      const attentionKey = questionId
        ? agentSessionQuestionAttentionKey(pending.scope, pending.sessionId, questionId)
        : agentSessionAttentionKey(pending.edge)
      const personSentAt = pending.summary?.personSentAt
      const cycleAlreadySettled =
        pending.groupRoom !== null &&
        ledger.isCycleSettled(scopeKey, { completionKey: attentionKey, personSentAt })
      const decision = resolveMultiAgentNotificationDecision({
        mode: effectiveMode,
        eventKind,
        hasActiveFollowUpWork: false,
        completionKey: attentionKey,
        lastAnnouncedCompletionKey: ledger.getLastAnnounced(scopeKey),
        cycleAlreadySettled
      })
      if (!decision.shouldNotify) {
        return 'duplicate'
      }
      ledger.claimFinalCompletion(scopeKey, attentionKey, {
        markCycleSettled: pending.groupRoom !== null,
        personSentAt
      })
      return 'deliver'
    },

    /** Handles host-marked quiet or NO_REPLY completions so any earlier held reply flushes once settled. */
    onQuietCompletion(
      edge: Extract<AgentSessionAttentionEdge, { type: 'completion' }>,
      summary: AgentSessionStatusSummary | undefined
    ): void {
      const { scope, sessionId } = edge.completion
      const groupRoom = readGroupRoomSafe(deps, sessionId)
      const scopeKey = mobileScopeKey(groupRoom, sessionId)
      flushScopeIfSettled({
        scopeKey,
        sessionId,
        scope,
        groupRoom,
        summary,
        completionKey: agentSessionAttentionKey(edge)
      })
    },

    /** Tracks active cycles and flushes deferred alerts when a session or room becomes idle. */
    observeStatus(
      summary: AgentSessionStatusSummary,
      scope: AgentSessionExecutionLocation,
      options: { replay: boolean }
    ): void {
      if (options.replay) {
        return
      }
      const groupRoom = readGroupRoomSafe(deps, summary.sessionId)
      const scopeKey = mobileScopeKey(groupRoom, summary.sessionId)
      const isBusy =
        summary.status === 'working' ||
        hasActiveChildWork(summary.children, undefined, summary.backgroundTasks)
      if (isBusy) {
        ledger.noteActiveWork(scopeKey)
        return
      }
      if (groupRoom) {
        deps.onMultiAgentSessionIdle?.(summary.sessionId)
      }
      flushScopeIfSettled({
        scopeKey,
        sessionId: summary.sessionId,
        scope,
        groupRoom,
        summary,
        completionKey: `status-idle:${summary.sessionId}:${summary.updatedAt}`
      })
    },

    forget(sessionId: string): void {
      ledger.clearScope(`session:${sessionId}`)
    },

    clear(): void {
      ledger.clear()
    }
  }
}
