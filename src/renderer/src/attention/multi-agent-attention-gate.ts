import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentStatusState
} from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '#shared/bot-types'
import { botGroupRoom, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupReplyMentions } from '#shared/bots/groups/bot-group-mentions'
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

const FENCED_CODE_BLOCK_RE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g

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

type GroupRoomRef = {
  group: BotGroup
  threadId: string | undefined
}

function stripFencedCodeBlocks(text: string): string {
  return text.replace(FENCED_CODE_BLOCK_RE, (match) => ' '.repeat(match.length))
}

function readOrchestrationContexts(
  state: MultiAgentAttentionState,
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
): Readonly<Record<string, AgentStatusOrchestrationContext>> | undefined {
  return orchestrationContexts ?? state.runtimeAgentOrchestrationByPaneKey
}

function groupScopeKey(groupRoom: GroupRoomRef): string {
  return `bot-group:${groupRoom.group.id}:${groupRoom.threadId ?? 'main'}`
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
  const mentions = botGroupReplyMentions(
    stripFencedCodeBlocks(lastAssistantMessage),
    room,
    bots,
    speaker.botId
  )
  return mentions.some(({ id }) => bots.some((bot) => bot.id === id && !bot.paused))
}

function hasActiveSiblingMembers(args: {
  state: MultiAgentAttentionState
  room: BotGroup
  excludeSessionId: string
  statusSnapshot?: Pick<
    ReadonlyMap<string, Pick<AgentSessionStatusSummary, 'status' | 'children' | 'backgroundTasks'>>,
    'get'
  >
  now: number
}): boolean {
  for (const member of args.room.members) {
    if (member.sessionId === args.excludeSessionId) {
      continue
    }
    const summary = args.statusSnapshot?.get(member.sessionId)
    if (
      summary &&
      (summary.status === 'working' ||
        hasActiveChildWork(summary.children, undefined, summary.backgroundTasks))
    ) {
      return true
    }
    const entry = args.state.agentStatusByPaneKey.get(chatPaneKey(member.sessionId))
    if (
      entry &&
      isAgentStatusFresh(entry, args.now) &&
      (entry.state === 'working' || hasActiveChildWork(entry.children, entry.subagents))
    ) {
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
  statusSnapshot?: Pick<
    ReadonlyMap<string, Pick<AgentSessionStatusSummary, 'status' | 'children' | 'backgroundTasks'>>,
    'get'
  >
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
  awaitingUser?: boolean
  attentionKey: string
  bots: readonly Pick<Bot, 'id' | 'name' | 'paused'>[]
  matchedBot?: Pick<Bot, 'notifications'> | null
  groupRoom: GroupRoomRef | null
  lastAssistantMessage?: string
  statusSummary?: Pick<AgentSessionStatusSummary, 'status' | 'children' | 'backgroundTasks'>
  statusSnapshot?: Pick<
    ReadonlyMap<string, Pick<AgentSessionStatusSummary, 'status' | 'children' | 'backgroundTasks'>>,
    'get'
  >
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}): MultiAgentNotificationDecision {
  const isNeedsUserInput =
    args.edgeType === 'prompt' ||
    args.agentState === 'blocked' ||
    args.agentState === 'waiting' ||
    args.awaitingUser === true
  const mode = resolveEffectiveMultiAgentNotificationMode({
    globalMode: args.state.settings?.notifications?.multiAgentNotificationMode,
    groupOverride: args.groupRoom?.group.notificationMode,
    botOverride: args.groupRoom ? undefined : args.matchedBot?.notifications?.multiAgentMode
  })
  if (isNeedsUserInput || mode === 'progress') {
    return resolveMultiAgentNotificationDecision({
      mode,
      eventKind: isNeedsUserInput ? 'needs-user-input' : 'final-completion',
      hasActiveFollowUpWork: false
    })
  }
  const row = args.state.agentStatusByPaneKey.get(args.paneKey)
  const scopeKey = args.groupRoom ? groupScopeKey(args.groupRoom) : `pane:${args.paneKey}`
  let hasActiveFollowUpWork = hasActivePaneSubtasks({
    state: args.state,
    paneKey: args.paneKey,
    row,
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
  const decision = resolveMultiAgentNotificationDecision({
    mode,
    eventKind,
    hasActiveFollowUpWork: false,
    completionKey: args.attentionKey,
    lastAnnouncedCompletionKey: finalCompletionLedger.getLastAnnounced(scopeKey)
  })
  if (decision.shouldNotify) {
    finalCompletionLedger.claimFinalCompletion(scopeKey, args.attentionKey)
  }
  return decision
}

export function recordDeferredGroupAttention(groupRoom: GroupRoomRef, flush: () => void): void {
  finalCompletionLedger.recordDeferredCompletion(groupScopeKey(groupRoom), flush)
}

/** If a final sibling finishes quietly (NO_REPLY), flush any real reply held from the same discussion. */
export function flushDeferredGroupAttentionIfSettled(args: {
  state: MultiAgentAttentionState
  groupRoom: GroupRoomRef
  sessionId: string
  bots: readonly Pick<Bot, 'id' | 'name' | 'paused'>[]
  attentionKey: string
  statusSnapshot?: Pick<
    ReadonlyMap<string, Pick<AgentSessionStatusSummary, 'status' | 'children' | 'backgroundTasks'>>,
    'get'
  >
  orchestrationContexts?: Readonly<Record<string, AgentStatusOrchestrationContext>>
}): void {
  const mode = resolveEffectiveMultiAgentNotificationMode({
    globalMode: args.state.settings?.notifications?.multiAgentNotificationMode,
    groupOverride: args.groupRoom.group.notificationMode
  })
  if (mode !== 'final-completion') {
    return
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
    return
  }
  const scopeKey = groupScopeKey(args.groupRoom)
  const deferred = finalCompletionLedger.takeDeferredCompletion(scopeKey)
  if (deferred && finalCompletionLedger.claimFinalCompletion(scopeKey, args.attentionKey)) {
    deferred()
  }
}

export function evaluateTerminalMultiAgentAttention(args: {
  state: MultiAgentAttentionState
  paneKey: string | undefined
  turnState: AgentStatusState | undefined
  agentStatus?: Pick<
    AgentStatusEntry,
    'children' | 'subagents' | 'terminalHandle' | 'orchestration'
  >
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
  const storedRow = args.paneKey ? args.state.agentStatusByPaneKey.get(args.paneKey) : undefined
  const hasActiveFollowUpWork = hasActivePaneSubtasks({
    state: args.state,
    paneKey: args.paneKey,
    row: args.agentStatus ?? storedRow,
    orchestrationContexts: args.orchestrationContexts
  })
  const scopeKey = `pane:${args.paneKey ?? 'global'}`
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
