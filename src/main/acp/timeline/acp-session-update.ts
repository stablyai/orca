import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { acpWindowUsage, type AcpContextTimeline } from './acp-context-usage'
import type { AcpDialect, AcpDialectNotification } from '../acp-dialects/acp-dialect'
import type { AcpBackgroundTaskTimeline } from './acp-background-task-timeline'
import type { AcpIdleWork } from './acp-idle-work'
import type { AcpSubagents } from './acp-subagents'
import type { AcpThreadGoalTimeline } from './acp-thread-goal-timeline'
import type { AcpTimelineOwnership } from './acp-timeline-ownership'
import type { AcpTurnFailures } from './acp-turn-failures'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AcpToolTimeline } from './acp-tool-timeline'
import type { SessionNotification, SessionUpdate } from '../generated/acp-protocol.generated'
import { hasStructuredPlanSteps, translateStructuredAcpPlanUpdate } from './acp-plan-update'
import { ACP_ANONYMOUS_TEXT_STREAM, acpNamedTextKey } from './acp-turn-messages'
import { recordBilledChatResponseUsage } from '../../usage/agent-window/chat-response-usage-ledger'

/** Updates that prove the planner advanced past a still-running execute call in the same turn. */
function advancesPastRunningExecute(update: SessionUpdate, dialect: AcpDialect): boolean {
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    return update.content.type !== 'text' || update.content.text.length > 0
  }
  return (
    update.sessionUpdate === 'plan' ||
    (dialect.structuredPlanTasks === true && update.sessionUpdate === 'plan_update') ||
    // Not `tool_call`: one step starts several calls at once, right after its usage_update.
    (dialect.usageEndsModelStep === true && update.sessionUpdate === 'usage_update')
  )
}

/** Updates that open the turn they belong to. */
export const ACP_SUBSTANTIVE_UPDATES = [
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan'
]

export function isAcpSubstantiveUpdate(update: SessionUpdate, dialect: AcpDialect): boolean {
  return (
    ACP_SUBSTANTIVE_UPDATES.includes(update.sessionUpdate) ||
    (dialect.structuredPlanTasks === true &&
      update.sessionUpdate === 'plan_update' &&
      hasStructuredPlanSteps(update))
  )
}

export function acpExtensionSideEvents(
  extension: Extract<AcpDialectNotification, { disposition: 'map' }> | undefined,
  join: ProviderTimelineJoin,
  at: number,
  context: {
    backgroundTasks: AcpBackgroundTaskTimeline
    subagents: AcpSubagents
    usage: AcpContextTimeline
    threadGoal: AcpThreadGoalTimeline
    dialect: AcpDialect
  },
  compacting: boolean
): ProviderTimelineEvent[] {
  const events: ProviderTimelineEvent[] = []
  if (extension?.backgroundTasks) {
    const tasks = extension.backgroundTasks.filter((task) => !context.subagents.has(task.taskId))
    events.push(...context.backgroundTasks.translate(tasks, join, at))
  }
  if (extension?.subagents) {
    events.push(...context.subagents.translate(extension.subagents, join, at))
  }
  if (extension) {
    events.push(...context.usage.notification(extension, context.dialect, join, compacting))
    // Live responses only (replays never get here): a run's or Dispatch's usage sums them.
    recordBilledChatResponseUsage(join.thread, at, extension.billedUsed)
  }
  events.push(...context.threadGoal.update(extension?.threadGoal, join, at))
  return events
}

export type AcpPreparedSessionUpdateContext = {
  ownership: AcpTimelineOwnership
  separateAnonymousText?: boolean
  running: () => string | undefined
  numbersMessages: boolean
  usage: AcpContextTimeline
  dialect: AcpDialect
  backgroundTasks: AcpBackgroundTaskTimeline
  subagents: AcpSubagents
  idleWork: AcpIdleWork
  threadGoal: AcpThreadGoalTimeline
  failures: AcpTurnFailures
}

export function translatePreparedAcpSessionUpdate(
  input: {
    standard: SessionNotification
    turn: string | undefined
    at: number
    join: ProviderTimelineJoin
  },
  context: AcpPreparedSessionUpdateContext
): ProviderTimelineEvent[] {
  const { standard, turn, at, join } = input
  const { update } = standard
  // Keep the envelope's turn and usage events, but don't switch text channels for a placeholder.
  if (context.dialect.isPlaceholderThought?.(update)) {
    return []
  }
  const running = context.running()
  const { numbersMessages } = context
  const prepared = context.ownership.prepareUpdate({ turn, update, running, join, numbersMessages })
  const emitted = acpSessionUpdate(standard, turn, at, {
    tools: context.ownership.tools,
    usage: context.usage,
    dialect: context.dialect,
    backgroundTasks: context.backgroundTasks,
    subagents: context.subagents,
    idleWork: context.idleWork,
    failures: context.failures,
    messageKey: prepared.messageKey,
    planSnapshotKey:
      context.dialect.structuredPlanTasks && hasStructuredPlanSteps(standard.update)
        ? context.ownership.messages.planSnapshotKey(turn, running)
        : undefined
  })
  const delta = emitted.find((event) => event.type === 'text.delta')
  // A user or named message separates anonymous replies even if tool progress keeps streaming.
  if (update.sessionUpdate === 'user_message_chunk' || (delta && 'id' in delta.item)) {
    context.separateAnonymousText = true
  } else if (delta && context.separateAnonymousText) {
    delta.startsMessage = true
    context.separateAnonymousText = false
  }
  context.failures.provisional.observeEmitted(turn, standard.update, delta !== undefined)
  return [...prepared.events, ...emitted]
}

export function acpSessionUpdate(
  notification: SessionNotification,
  turn: string | undefined,
  at: number,
  context: {
    tools: AcpToolTimeline
    usage?: AcpContextTimeline
    dialect: AcpDialect
    backgroundTasks: AcpBackgroundTaskTimeline
    subagents: AcpSubagents
    idleWork: AcpIdleWork
    failures: AcpTurnFailures
    messageKey?: string
    planSnapshotKey?: string
    scope?: AgentJournalTurnScope
  }
): ProviderTimelineEvent[] {
  const update = notification.update
  const join = {
    join: {
      thread: notification.sessionId,
      ...(turn === undefined ? {} : { turn }),
      ...(context.scope ? { scope: context.scope } : {})
    }
  }
  const retry = context.failures.retry(update, turn, at, join.join)
  if (retry) {
    return retry
  }
  const handedOff =
    turn !== undefined &&
    context.dialect.inTurnBackgroundExecute &&
    advancesPastRunningExecute(update, context.dialect)
      ? context.tools.background(turn, join.join, {
          executeOnly: true,
          liveInTurn: true,
          at
        })
      : null
  const prefix =
    handedOff && handedOff.tasks.length > 0
      ? [...handedOff.events, ...context.backgroundTasks.translate(handedOff.tasks, join.join, at)]
      : []
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const channel = update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'assistant'
      const body: ProviderTimelineEvent =
        update.content.type === 'text'
          ? {
              type: 'text.delta',
              item: context.messageKey
                ? { id: context.messageKey }
                : update.messageId
                  ? { id: acpNamedTextKey(update.messageId, channel) }
                  : { stream: ACP_ANONYMOUS_TEXT_STREAM },
              channel,
              text: update.content.text,
              join: {
                ...join.join,
                ...(update.messageId
                  ? {
                      scopeItems: [
                        acpNamedTextKey(update.messageId, 'assistant'),
                        acpNamedTextKey(update.messageId, 'reasoning')
                      ]
                    }
                  : {})
              }
            }
          : { type: 'provider.frame', frameKind: update.sessionUpdate, payload: update, ...join }
      return [...prefix, body]
    }
    case 'user_message_chunk':
      // The original send already owns a journal row.
      return []
    case 'tool_call':
    case 'tool_call_update': {
      const { tools, dialect, backgroundTasks, subagents } = context
      const applyIdleWork = (call?: AgentJournalToolCallItem): void => {
        if (!dialect.toolIdleWork) {
          return
        }
        context.idleWork.apply(
          update.toolCallId,
          dialect.toolIdleWork(update, call),
          update.status === 'completed' || update.status === 'failed',
          update.sessionUpdate === 'tool_call',
          at
        )
      }
      const backgrounded = tools.backgroundTask(update, dialect, at, (id) =>
        backgroundTasks.hasTask(id)
      )
      if (backgrounded) {
        applyIdleWork()
        return [
          ...prefix,
          ...backgroundTasks.translateBackgrounded(backgrounded, update, dialect, join.join, at)
        ]
      }
      const events = tools.translate(update, dialect, join.join, at)
      const tool = events[0]
      const body = tool && 'body' in tool && tool.body?.kind === 'tool-call' ? tool.body : null
      const call = body ? tools.wholeCall(update.toolCallId, body) : null
      if (turn !== undefined && call && dialect.agentTaskKill?.isKill(call)) {
        tools.backgrounded.noteAgentKill()
      }
      if (call) {
        applyIdleWork(call)
      }
      const subagentUpdates = call
        ? (dialect.toolSubagents?.(update, call, {
            pending: tools.isPending(update.toolCallId),
            rememberedSubagentId: tools.subagentId(update.toolCallId)
          }) ?? [])
        : []
      if (update.status === 'completed' || update.status === 'failed') {
        tools.forgetSubagentId(update.toolCallId)
      } else if (subagentUpdates[0]?.id) {
        tools.rememberSubagentId(update.toolCallId, subagentUpdates[0].id)
      }
      // Register subagents before excluding them from background tasks.
      const subagentEvents = subagents.translate(subagentUpdates, join.join, at)
      const tasks = (call ? (dialect.toolBackgroundTasks?.(update, call, at) ?? []) : []).filter(
        (task) => !subagents.has(task.taskId)
      )
      return [
        ...prefix,
        ...events,
        ...backgroundTasks.translate(tasks, join.join, at),
        ...subagentEvents
      ]
    }
    case 'plan':
    case 'plan_update':
    case 'plan_removed': {
      if (context.dialect.structuredPlanTasks) {
        const event = translateStructuredAcpPlanUpdate(
          update,
          turn,
          join.join,
          context.planSnapshotKey
        )
        return event ? [...prefix, event] : prefix
      }
      if (update.sessionUpdate !== 'plan') {
        return [
          { type: 'provider.frame', frameKind: update.sessionUpdate, payload: update, ...join }
        ]
      }
      return [
        ...prefix,
        {
          type: 'item.update',
          item: `plan:${turn ?? 'thread'}`,
          body: {
            kind: 'status',
            presentation: 'plan-document',
            text: update.entries
              .map(
                (entry) =>
                  `- [${entry.status === 'completed' ? 'x' : entry.status === 'in_progress' ? '~' : ' '}] ${entry.content}`
              )
              .join('\n')
          },
          ...join
        }
      ]
    }
    case 'usage_update':
      return [
        ...prefix,
        ...(context.usage
          ? context.usage.update(acpWindowUsage(update, at), join.join)
          : [{ type: 'context.usage' as const, usage: acpWindowUsage(update, at), ...join }])
      ]
    case 'available_commands_update':
    case 'current_mode_update':
    case 'config_option_update':
    case 'session_info_update':
      // Options, commands and titles update outside the timeline.
      return []
    case 'compaction_update':
    case 'compaction_summary_chunk':
      return [{ type: 'provider.frame', frameKind: update.sessionUpdate, payload: update, ...join }]
  }
}
