import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentStatusState
} from '#shared/agent-status/contracts/agent-status-types'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { Bot } from '#shared/bot-types'
import { botGroupRoom, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupPendingReplyMentions } from '#shared/bots/groups/bot-group-mentions'
import {
  classifyMultiAgentNotificationEvent,
  createFinalCompletionLedger,
  hasActiveChildWork,
  hasActiveOrchestratedWorkersForParent,
  resolveEffectiveMultiAgentNotificationMode,
  resolveMultiAgentNotificationDecision,
  type MultiAgentNotificationDecision,
  type MultiAgentNotificationMode
} from '#shared/notifications/multi-agent-notification-policy'

const finalCompletionLedger = createFinalCompletionLedger<() => void>()

export function resetMultiAgentAttentionLedger(): void {
  finalCompletionLedger.clear()
}

type MultiAgentAttentionState = {
  settings?: {
    notifications?: {
      multiAgentNotificationMode?: MultiAgentNotificationMode
    }
  } | null
  agentStatusByPaneKey: Pick<ReadonlyMap<string, AgentStatusEntry>, 'get'>
  runtimeAgentOrchestrationByPaneKey?: Record<string, AgentStatusOrchestrationContext>
}

export type GroupRoomRef = {
  group: BotGroup
  threadId: string | undefined
}

type BotMentionCandidate = Pick<Bot, 'id' | 'name' | 'paused'> & Partial<Pick<Bot, 'notifications'>>

type StatusSummarySlice = Pick<
  AgentSessionStatusSummary,
  'status' | 'children' | 'backgroundTasks' | 'personSentAt'
>

export function groupScopeKey(groupRoom: GroupRoomRef): string {
  return `bot-group:${groupRoom.group.id}:${groupRoom.threadId ?? 'main'}`
}

export function paneScopeKey(paneKey: string): string {
  return `pane:${paneKey}`
}

function readOrchestrationContexts(
  state: MultiAgentAttentionState,
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
): Readonly<Record<string, AgentStatusOrchestrationContext>> | undefined {
  return orchestrationContexts ?? state.runtimeAgentOrchestrationByPaneKey
}

function findReplyingBotOverride(
  groupRoom: GroupRoomRef | null,
  bots: readonly BotMentionCandidate[],
  sessionId: string,
  matchedBot?: Pick<Bot, 'notifications'> | null
) {
  if (matchedBot?.notifications?.multiAgentMode !== undefined) {
    return matchedBot.notifications.multiAgentMode
  }
  if (!groupRoom) {
    return undefined
  }
  const room = groupRoom.threadId
    ? botGroupRoom(groupRoom.group, groupRoom.threadId)
    : groupRoom.group
  const member = room.members.find((candidate) => candidate.sessionId === sessionId)
  if (!member) {
    return undefined
  }
  return bots.find((bot) => bot.id === member.botId)?.notifications?.multiAgentMode
}

function hasActiveMentionHandoff(
  room: BotGroup,
  bots: readonly Pick<Bot, 'id' | 'name' | 'paused'>[],
  speakerSessionId: string,
  lastAssistantMessage: string | undefined
): boolean {
  if (!lastAssistantMessage) {
    return false
  }
  const speaker = room.members.find((member) => member.sessionId === speakerSessionId)
  if (!speaker) {
    return false
  }
  const mentions = botGroupPendingReplyMentions(lastAssistantMessage, room, bots, speaker.botId)
  return mentions.some(({ id }) => bots.some((bot) => bot.id === id && !bot.paused))
}

function hasActiveSiblingMembers(args: {
  state: MultiAgentAttentionState
  room: BotGroup
  excludeSessionId: string
  statusSnapshot?: Pick<ReadonlyMap<string, StatusSummarySlice>, 'get'>
  now: number
}): boolean {
  for (const member of args.room.members) {
    const summary = args.statusSnapshot?.get(member.sessionId)
    const entry = args.state.agentStatusByPaneKey.get(chatPaneKey(member.sessionId))
    const freshEntry = entry && isAgentStatusFresh(entry, args.now) ? entry : undefined
    const hasChild =
      (summary !== undefined &&
        hasActiveChildWork(summary.children, undefined, summary.backgroundTasks)) ||
      (freshEntry !== undefined && hasActiveChildWork(freshEntry.children, freshEntry.subagents))
    if (hasChild) {
      return true
    }
    if (member.sessionId === args.excludeSessionId) {
      continue
    }
    if (summary?.status === 'working' || freshEntry?.state === 'working') {
      return true
    }
  }
  return false
}

function hasActiveGroupDiscussionWork(args: {
  state: MultiAgentAttentionState
  groupRoom: GroupRoomRef
  sessionId: string
  bots: readonly Pick<Bot, 'id' | 'name' | 'paused'>[]
  lastAssistantMessage?: string
  statusSnapshot?: Pick<ReadonlyMap<string, StatusSummarySlice>, 'get'>
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
  now?: number
}): { hasActiveWork: boolean; hasMentionHandoff: boolean } {
  const room = args.groupRoom.threadId
    ? botGroupRoom(args.groupRoom.group, args.groupRoom.threadId)
    : args.groupRoom.group
  const hasMentionHandoff = hasActiveMentionHandoff(
    room,
    args.bots,
    args.sessionId,
    args.lastAssistantMessage
  )
  if (hasMentionHandoff) {
    return { hasActiveWork: true, hasMentionHandoff: true }
  }
  const now = args.now ?? Date.now()
  if (
    hasActiveSiblingMembers({
      state: args.state,
      room,
      excludeSessionId: args.sessionId,
      statusSnapshot: args.statusSnapshot,
      now
    })
  ) {
    return { hasActiveWork: true, hasMentionHandoff: false }
  }
  const memberPaneKeys = room.members.map((member) => chatPaneKey(member.sessionId))
  const hasRoomWorkers = hasActiveOrchestratedWorkersForParent(
    readOrchestrationContexts(args.state, args.orchestrationContexts),
    { paneKeys: memberPaneKeys }
  )
  return { hasActiveWork: hasRoomWorkers, hasMentionHandoff: false }
}

function hasActivePaneSubtasks(args: {
  state: MultiAgentAttentionState
  paneKey: string | undefined
  row?: Pick<AgentStatusEntry, 'children' | 'subagents' | 'terminalHandle' | 'orchestration'>
  statusSummary?: Pick<AgentSessionStatusSummary, 'children' | 'backgroundTasks'>
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}): boolean {
  if (
    hasActiveChildWork(
      args.statusSummary?.children ?? args.row?.children,
      args.row?.subagents,
      args.statusSummary?.backgroundTasks
    )
  ) {
    return true
  }
  const terminalHandles = [
    args.row?.terminalHandle,
    args.row?.orchestration?.coordinatorHandle
  ].filter((handle): handle is string => Boolean(handle))
  return hasActiveOrchestratedWorkersForParent(
    readOrchestrationContexts(args.state, args.orchestrationContexts),
    {
      paneKeys: args.paneKey ? [args.paneKey] : undefined,
      terminalHandles
    }
  )
}

export function evaluateStructuredMultiAgentAttention(args: {
  state: MultiAgentAttentionState
  sessionId: string
  paneKey: string
  edgeType: 'prompt' | 'completion'
  agentState: AgentStatusState
  outcome?: AgentJournalTurnOutcome
  awaitingUser?: boolean
  attentionKey: string
  bots: readonly BotMentionCandidate[]
  matchedBot?: Pick<Bot, 'notifications'> | null
  groupRoom: GroupRoomRef | null
  lastAssistantMessage?: string
  statusSummary?: StatusSummarySlice
  statusSnapshot?: Pick<ReadonlyMap<string, StatusSummarySlice>, 'get'>
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}): MultiAgentNotificationDecision {
  const isNeedsUserInput =
    args.edgeType === 'prompt' ||
    args.agentState === 'blocked' ||
    args.agentState === 'waiting' ||
    args.awaitingUser === true
  const isFailure = args.edgeType === 'completion' && args.outcome === 'failure'
  const mode = resolveEffectiveMultiAgentNotificationMode({
    globalMode: args.state.settings?.notifications?.multiAgentNotificationMode,
    groupOverride: args.groupRoom?.group.notificationMode,
    botOverride: findReplyingBotOverride(args.groupRoom, args.bots, args.sessionId, args.matchedBot)
  })
  if (isNeedsUserInput || isFailure || mode === 'progress') {
    return resolveMultiAgentNotificationDecision({
      mode,
      eventKind: classifyMultiAgentNotificationEvent({ isNeedsUserInput, isFailure }),
      hasActiveFollowUpWork: false
    })
  }
  const row = args.state.agentStatusByPaneKey.get(args.paneKey)
  const freshRow = row && isAgentStatusFresh(row, Date.now()) ? row : undefined
  const scopeKey = args.groupRoom ? groupScopeKey(args.groupRoom) : paneScopeKey(args.paneKey)
  let hasActiveFollowUpWork = hasActivePaneSubtasks({
    state: args.state,
    paneKey: args.paneKey,
    row: freshRow,
    statusSummary: args.statusSummary,
    orchestrationContexts: args.orchestrationContexts
  })
  let isInterAgentReply = false
  if (args.groupRoom && !hasActiveFollowUpWork) {
    const groupWork = hasActiveGroupDiscussionWork({
      state: args.state,
      groupRoom: args.groupRoom,
      sessionId: args.sessionId,
      bots: args.bots,
      lastAssistantMessage: args.lastAssistantMessage,
      statusSnapshot: args.statusSnapshot,
      orchestrationContexts: args.orchestrationContexts
    })
    hasActiveFollowUpWork = groupWork.hasActiveWork
    isInterAgentReply = groupWork.hasMentionHandoff || groupWork.hasActiveWork
  }
  const eventKind = classifyMultiAgentNotificationEvent({
    isNeedsUserInput: false,
    isFailure: false,
    isIntermediateSubtaskTurn: !args.groupRoom && hasActiveFollowUpWork,
    isInterAgentReply
  })
  if (hasActiveFollowUpWork) {
    finalCompletionLedger.noteActiveWork(scopeKey)
    return resolveMultiAgentNotificationDecision({
      mode,
      eventKind,
      hasActiveFollowUpWork: true
    })
  }
  const personSentAt = args.statusSummary?.personSentAt
  const cycleAlreadySettled =
    args.groupRoom !== null &&
    finalCompletionLedger.isCycleSettled(scopeKey, {
      completionKey: args.attentionKey,
      personSentAt
    })
  const decision = resolveMultiAgentNotificationDecision({
    mode,
    eventKind,
    hasActiveFollowUpWork: false,
    completionKey: args.attentionKey,
    lastAnnouncedCompletionKey: finalCompletionLedger.getLastAnnounced(scopeKey),
    cycleAlreadySettled
  })
  if (decision.shouldNotify) {
    finalCompletionLedger.claimFinalCompletion(scopeKey, args.attentionKey, {
      markCycleSettled: args.groupRoom !== null,
      personSentAt
    })
  }
  return decision
}

export function noteMultiAgentActiveWork(scopeKey: string): void {
  finalCompletionLedger.noteActiveWork(scopeKey)
}

export function hasDeferredMultiAgentAttention(scopeKey: string): boolean {
  return finalCompletionLedger.hasDeferred(scopeKey)
}

export function listDeferredSoloPaneKeys(): string[] {
  const panes: string[] = []
  for (const scopeKey of finalCompletionLedger.listDeferredScopes()) {
    if (scopeKey.startsWith('pane:')) {
      panes.push(scopeKey.slice('pane:'.length))
    }
  }
  return panes
}

export function recordDeferredGroupAttention(groupRoom: GroupRoomRef, flush: () => void): void {
  finalCompletionLedger.recordDeferredCompletion(groupScopeKey(groupRoom), flush)
}

export function recordDeferredSoloAttention(paneKey: string, flush: () => void): void {
  finalCompletionLedger.recordDeferredCompletion(paneScopeKey(paneKey), flush)
}

/** If a final sibling finishes quietly (NO_REPLY / quiet: true) or becomes idle, flush any held reply once settled. */
export function flushDeferredGroupAttentionIfSettled(args: {
  state: MultiAgentAttentionState
  groupRoom: GroupRoomRef
  sessionId: string
  bots: readonly BotMentionCandidate[]
  matchedBot?: Pick<Bot, 'notifications'> | null
  attentionKey: string
  personSentAt?: number
  statusSnapshot?: Pick<ReadonlyMap<string, StatusSummarySlice>, 'get'>
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}): boolean {
  const scopeKey = groupScopeKey(args.groupRoom)
  if (!finalCompletionLedger.hasDeferred(scopeKey)) {
    return false
  }
  const mode = resolveEffectiveMultiAgentNotificationMode({
    globalMode: args.state.settings?.notifications?.multiAgentNotificationMode,
    groupOverride: args.groupRoom.group.notificationMode,
    botOverride: findReplyingBotOverride(args.groupRoom, args.bots, args.sessionId, args.matchedBot)
  })
  if (mode !== 'final-completion') {
    const deferred = finalCompletionLedger.takeDeferredCompletion(scopeKey)
    if (deferred) {
      deferred()
      return true
    }
    return false
  }
  const { hasActiveWork } = hasActiveGroupDiscussionWork({
    state: args.state,
    groupRoom: args.groupRoom,
    sessionId: args.sessionId,
    bots: args.bots,
    statusSnapshot: args.statusSnapshot,
    orchestrationContexts: args.orchestrationContexts
  })
  if (hasActiveWork) {
    return false
  }
  const deferred = finalCompletionLedger.takeDeferredCompletion(scopeKey)
  if (
    deferred &&
    finalCompletionLedger.claimFinalCompletion(scopeKey, args.attentionKey, {
      markCycleSettled: true,
      personSentAt: args.personSentAt
    })
  ) {
    deferred()
    return true
  }
  return false
}

/** Flush a deferred solo completion once its child subtasks and orchestrated workers settle. */
export function flushDeferredSoloAttentionIfSettled(args: {
  state: MultiAgentAttentionState
  paneKey: string
  attentionKey: string
  statusSummary?: Pick<AgentSessionStatusSummary, 'children' | 'backgroundTasks'>
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}): boolean {
  const scopeKey = paneScopeKey(args.paneKey)
  if (!finalCompletionLedger.hasDeferred(scopeKey)) {
    return false
  }
  const row = args.state.agentStatusByPaneKey.get(args.paneKey)
  const freshRow = row && isAgentStatusFresh(row, Date.now()) ? row : undefined
  if (
    hasActivePaneSubtasks({
      state: args.state,
      paneKey: args.paneKey,
      row: freshRow,
      statusSummary: args.statusSummary,
      orchestrationContexts: args.orchestrationContexts
    })
  ) {
    return false
  }
  const deferred = finalCompletionLedger.takeDeferredCompletion(scopeKey)
  if (deferred && finalCompletionLedger.claimFinalCompletion(scopeKey, args.attentionKey)) {
    deferred()
    return true
  }
  return false
}

export function evaluateTerminalMultiAgentAttention(args: {
  state: MultiAgentAttentionState
  paneKey: string | undefined
  turnState: AgentStatusState | undefined
  completionSource?: 'hook' | 'title' | 'process-exit'
  agentStatus?: Pick<
    AgentStatusEntry,
    'children' | 'subagents' | 'terminalHandle' | 'orchestration'
  > | null
  notificationId?: string | null
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}): MultiAgentNotificationDecision {
  const isNeedsUserInput = args.turnState === 'blocked' || args.turnState === 'waiting'
  const mode = resolveEffectiveMultiAgentNotificationMode({
    globalMode: args.state.settings?.notifications?.multiAgentNotificationMode
  })
  if (isNeedsUserInput || mode === 'progress') {
    return resolveMultiAgentNotificationDecision({
      mode,
      eventKind: isNeedsUserInput ? 'needs-user-input' : 'final-completion',
      hasActiveFollowUpWork: false
    })
  }
  const scopeKey = `pane:${args.paneKey ?? 'global'}`
  // A confirmed process-exit ended the agent work in this pane; do not drop its exit alert behind an unretired row.
  const hasActiveFollowUpWork =
    args.completionSource === 'process-exit' && args.agentStatus === null
      ? false
      : (() => {
          let row = args.agentStatus ?? undefined
          if (args.agentStatus === undefined && args.paneKey) {
            const stored = args.state.agentStatusByPaneKey.get(args.paneKey)
            if (stored && isAgentStatusFresh(stored, Date.now())) {
              row = stored
            }
          }
          return hasActivePaneSubtasks({
            state: args.state,
            paneKey: args.paneKey,
            row,
            orchestrationContexts: args.orchestrationContexts
          })
        })()
  if (hasActiveFollowUpWork) {
    finalCompletionLedger.noteActiveWork(scopeKey)
    return resolveMultiAgentNotificationDecision({
      mode,
      eventKind: 'intermediate-subtask-turn',
      hasActiveFollowUpWork: true
    })
  }
  const completionKey = args.notificationId ?? undefined
  const decision = resolveMultiAgentNotificationDecision({
    mode,
    eventKind: 'final-completion',
    hasActiveFollowUpWork: false,
    completionKey,
    lastAnnouncedCompletionKey: finalCompletionLedger.getLastAnnounced(scopeKey)
  })
  if (decision.shouldNotify && completionKey !== undefined) {
    finalCompletionLedger.claimFinalCompletion(scopeKey, completionKey)
  }
  return decision
}
