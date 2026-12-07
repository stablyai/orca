import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { acpWindowUsage, type AcpContextTimeline } from './acp-context-usage'
import type { AcpDialect, AcpDialectNotification } from '../acp-dialects/acp-dialect'
import type { AcpBackgroundTaskTimeline } from './acp-background-task-timeline'
import type { AcpSubagents } from './acp-subagents'
import type { AcpThreadGoalTimeline } from './acp-thread-goal-timeline'
import type { AcpTimelineOwnership } from './acp-timeline-ownership'
import type { AcpTurnFailures } from './acp-turn-failures'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AcpToolTimeline } from './acp-tool-timeline'
import type {
  PlanEntry,
  SessionNotification,
  SessionUpdate
} from '../generated/acp-protocol.generated'
import {
  ACP_STANDARD_PLAN_ID,
  acpNamedPlanId
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { ACP_ANONYMOUS_TEXT_STREAM, acpNamedTextKey } from './acp-turn-messages'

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
    update.sessionUpdate === 'tool_call'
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

const visiblePlanSteps = (entries: readonly PlanEntry[]) =>
  entries.flatMap(({ content, status }) =>
    content.trim().length > 0 ? [{ title: content, status }] : []
  )

const isStructuredPlanSnapshot = (update: SessionUpdate): boolean =>
  (update.sessionUpdate === 'plan' && update.entries.some((e) => e.content.trim().length > 0)) ||
  (update.sessionUpdate === 'plan_update' &&
    update.plan.type === 'items' &&
    acpNamedPlanId(update.plan.planId) !== undefined &&
    update.plan.entries.some((e) => e.content.trim().length > 0))

export function isAcpSubstantiveUpdate(update: SessionUpdate, dialect: AcpDialect): boolean {
  return (
    ACP_SUBSTANTIVE_UPDATES.includes(update.sessionUpdate) ||
    (dialect.structuredPlanTasks === true &&
      update.sessionUpdate === 'plan_update' &&
      isStructuredPlanSnapshot(update))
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
  }
): ProviderTimelineEvent[] {
  const events: ProviderTimelineEvent[] = []
  if (extension?.backgroundTasks) {
    const tasks = extension.backgroundTasks.filter((task) => !context.subagents.has(task.taskId))
    events.push(...context.backgroundTasks.translate(tasks, join))
  }
  if (extension?.subagents) {
    events.push(...context.subagents.translate(extension.subagents, join, at))
  }
  events.push(...context.usage.update(extension?.usage, join))
  events.push(...context.threadGoal.update(extension?.threadGoal, join, at))
  return events
}

export type AcpPreparedSessionUpdateContext = {
  ownership: AcpTimelineOwnership
  running: () => string | undefined
  numbersMessages: boolean
  usage: AcpContextTimeline
  dialect: AcpDialect
  backgroundTasks: AcpBackgroundTaskTimeline
  subagents: AcpSubagents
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
  const running = context.running()
  const prepared = context.ownership.prepareUpdate({
    turn,
    update: standard.update,
    running,
    join,
    numbersMessages: context.numbersMessages
  })
  const emitted = acpSessionUpdate(standard, turn, at, {
    tools: context.ownership.tools,
    usage: context.usage,
    dialect: context.dialect,
    backgroundTasks: context.backgroundTasks,
    subagents: context.subagents,
    failures: context.failures,
    messageKey: prepared.messageKey,
    planSnapshotKey:
      context.dialect.structuredPlanTasks && isStructuredPlanSnapshot(standard.update)
        ? context.ownership.messages.planSnapshotKey(turn, running)
        : undefined
  })
  context.failures.provisional.observeEmitted(
    turn,
    standard.update,
    emitted.some((event) => event.type === 'text.delta')
  )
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
          excludeCallId: update.sessionUpdate === 'tool_call' ? update.toolCallId : undefined,
          liveInTurn: true,
          at
        })
      : null
  const prefix =
    handedOff && handedOff.tasks.length > 0
      ? [...handedOff.events, ...context.backgroundTasks.translate(handedOff.tasks, join.join)]
      : []
  const structuredPlanEvent = (
    planId: string,
    steps: { title: string; status: PlanEntry['status'] }[]
  ): ProviderTimelineEvent => ({
    type: 'item.update',
    item:
      context.planSnapshotKey ?? `acp-plan-snapshot:${JSON.stringify([turn ?? 'thread', planId])}`,
    body: { kind: 'tool-call', name: 'update_steps', state: 'completed', input: { planId, steps } },
    ...join
  })
  // Minimal clear frames stay tiny so oversized `_meta` or markdown content can never truncate them.
  const clearPlanEvent = (barePlanId: string | undefined): ProviderTimelineEvent =>
    barePlanId === undefined
      ? {
          type: 'provider.frame',
          frameKind: 'plan',
          payload: { sessionUpdate: 'plan', entries: [] },
          ...join
        }
      : {
          type: 'provider.frame',
          frameKind: 'plan_removed',
          payload: { sessionUpdate: 'plan_removed', planId: barePlanId },
          ...join
        }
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
      const backgrounded = tools.backgroundTask(update, dialect, at)
      if (backgrounded) {
        return [...prefix, ...backgroundTasks.translate([backgrounded], join.join)]
      }
      const events = tools.translate(update, dialect, join.join, at)
      const tool = events[0]
      const body = tool && 'body' in tool && tool.body?.kind === 'tool-call' ? tool.body : null
      const call = body ? tools.wholeCall(update.toolCallId, body) : null
      const subagentUpdates = call ? (dialect.toolSubagents?.(update, call) ?? []) : []
      // Register subagents before excluding them from background tasks.
      const subagentEvents = subagents.translate(subagentUpdates, join.join, at)
      const tasks = (call ? (dialect.toolBackgroundTasks?.(update, call) ?? []) : []).filter(
        (task) => !subagents.has(task.taskId)
      )
      return [
        ...prefix,
        ...events,
        ...backgroundTasks.translate(tasks, join.join),
        ...subagentEvents
      ]
    }
    case 'plan':
      if (context.dialect.structuredPlanTasks) {
        const steps = visiblePlanSteps(update.entries)
        return [
          ...prefix,
          steps.length > 0
            ? structuredPlanEvent(ACP_STANDARD_PLAN_ID, steps)
            : clearPlanEvent(undefined)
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
    case 'usage_update':
      return context.usage
        ? context.usage.update(acpWindowUsage(update, at), join.join)
        : [{ type: 'context.usage', usage: acpWindowUsage(update, at), ...join }]
    case 'available_commands_update':
    case 'current_mode_update':
    case 'config_option_update':
    case 'session_info_update':
      // Options, commands and titles update outside the timeline.
      return []
    case 'plan_update':
      if (context.dialect.structuredPlanTasks) {
        const bareId = update.plan.planId.trim()
        const scopedId = acpNamedPlanId(bareId)
        if (!scopedId) {
          return prefix
        }
        const steps = update.plan.type === 'items' ? visiblePlanSteps(update.plan.entries) : []
        return [
          ...prefix,
          steps.length > 0 ? structuredPlanEvent(scopedId, steps) : clearPlanEvent(bareId)
        ]
      }
      return [{ type: 'provider.frame', frameKind: update.sessionUpdate, payload: update, ...join }]
    case 'plan_removed':
      if (context.dialect.structuredPlanTasks) {
        const bareId = update.planId.trim()
        return bareId ? [clearPlanEvent(bareId)] : []
      }
      return [{ type: 'provider.frame', frameKind: update.sessionUpdate, payload: update, ...join }]
    case 'compaction_update':
    case 'compaction_summary_chunk':
      return [{ type: 'provider.frame', frameKind: update.sessionUpdate, payload: update, ...join }]
  }
}
