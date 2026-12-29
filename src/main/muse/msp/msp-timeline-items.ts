// Translate Muse MSP items, plans, goals, diffs, and turn failures.

import { AGENT_SESSION_THREAD_GOAL_PRESENTATION } from '#shared/agent-session/thread-goals/agent-session-thread-goal'
import type {
  AgentJournalThreadGoal,
  AgentJournalThreadGoalStatus
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { ACP_STANDARD_PLAN_ID } from '#shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { safeParseMspArgs } from './msp-subagent-stream'
import { isMspRecord, mspGoalSchema, type MspItem, type MspTurnCompleted } from './msp-protocol'

export function mapMspTodoStatus(raw: string): 'pending' | 'in_progress' | 'completed' {
  if (raw === 'inProgress' || raw === 'in_progress') {
    return 'in_progress'
  }
  if (raw === 'completed' || raw === 'cancelled') {
    return 'completed'
  }
  return 'pending'
}

export function mapMspGoalStatus(raw: string): AgentJournalThreadGoalStatus {
  switch (raw) {
    case 'active':
    case 'paused':
    case 'blocked':
    case 'usageLimited':
    case 'budgetLimited':
    case 'complete':
      return raw
    case 'completed':
      return 'complete'
    default:
      return 'active'
  }
}

function extractDiffHeaderPath(patch: string, pattern: RegExp): string | null {
  const candidate = pattern.exec(patch)?.[1]?.trim()
  return candidate && candidate !== '/dev/null' ? candidate : null
}

export function extractFirstDiffPath(patch: string): string | null {
  return (
    extractDiffHeaderPath(patch, /^\+\+\+\s+(?:b\/)?([^\t\r\n]+)/m) ??
    // A removed `-- comment` line also starts with `--- `; only a file header has `+++ ` right after it.
    extractDiffHeaderPath(patch, /^--- (?:a\/)?([^\t\r\n]+)(?:\t[^\n]*)?\r?\n\+\+\+ /m)
  )
}

export type MspTodoReplay = (params: unknown, cursor?: string) => void

function todoSteps(record: Record<string, unknown> | null) {
  if (!Array.isArray(record?.items)) {
    return null
  }
  const steps = record.items.flatMap((entry) => {
    if (!isMspRecord(entry)) {
      return []
    }
    const title = typeof entry.text === 'string' ? entry.text.trim() : ''
    const status = typeof entry.status === 'string' ? mapMspTodoStatus(entry.status) : 'pending'
    return title ? [{ title, status }] : []
  })
  return record.items.length > 0 && steps.length === 0 ? null : steps
}

export class MspTodoLists {
  private serial = 0
  private latest = 0
  private lastUnkeyed?: { turn?: string; steps: NonNullable<ReturnType<typeof todoSteps>> }

  // A delayed gap page must not replace a newer plan or undo a clear.
  replay(
    getJoin: () => ProviderTimelineJoin,
    emit: (events: ProviderTimelineEvent[]) => void
  ): MspTodoReplay {
    const order = ++this.serial
    return (params, cursor) => {
      const join = getJoin()
      if (
        order < this.latest ||
        !isMspRecord(params) ||
        (params.sessionId && params.sessionId !== join.thread)
      ) {
        return
      }
      const events = this.translate(params, join, Date.now(), order, cursor)
      if (events.length) {
        emit(events)
      }
    }
  }

  translate(
    record: Record<string, unknown> | null,
    join: ProviderTimelineJoin,
    at: number,
    order?: number,
    cursor?: string
  ): ProviderTimelineEvent[] {
    const steps = todoSteps(record)
    if (!steps) {
      return []
    }
    const serial = ++this.serial
    this.latest = order ?? serial
    // A cursor identifies replays. Without one, fold only consecutive identical lists in this turn.
    const view = cursor ?? record?.viewCursor
    const keyed = typeof view === 'string' && view.length > 0
    if (
      !keyed &&
      this.lastUnkeyed &&
      this.lastUnkeyed.turn === join.turn &&
      this.lastUnkeyed.steps.length === steps.length &&
      this.lastUnkeyed.steps.every(
        ({ title, status }, i) => title === steps[i]!.title && status === steps[i]!.status
      )
    ) {
      return []
    }
    this.lastUnkeyed = keyed ? undefined : { turn: join.turn, steps }
    const snapshotKey = keyed ? `view:${view}` : `${at}:${serial}`
    return [
      {
        type: 'item.update',
        item: `muse-plan:${snapshotKey}`,
        body: {
          kind: 'tool-call',
          name: 'update_steps',
          state: 'completed',
          input: { planId: ACP_STANDARD_PLAN_ID, steps }
        },
        join
      }
    ]
  }
}

export function translateMspGoalChanged(
  record: Record<string, unknown> | null,
  at: number,
  join: ProviderTimelineJoin
): ProviderTimelineEvent[] {
  const rawGoal = record?.goal
  if (rawGoal === null) {
    return [
      {
        type: 'item.update',
        item: `muse-goal-cleared:${at}`,
        body: {
          kind: 'status',
          text: 'Goal cleared',
          presentation: AGENT_SESSION_THREAD_GOAL_PRESENTATION,
          threadGoal: { state: 'cleared' }
        },
        join
      }
    ]
  }
  const parsed = mspGoalSchema.safeParse(rawGoal)
  if (!parsed.success) {
    return []
  }
  const g = parsed.data
  const goal: AgentJournalThreadGoal = {
    objective: g.objective,
    status: mapMspGoalStatus(g.status),
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: g.createdAtMs ?? at,
    updatedAt: g.updatedAtMs ?? at
  }
  return [
    {
      type: 'item.update',
      item: `muse-goal:${goal.createdAt}`,
      body: {
        kind: 'status',
        text: `Goal: ${goal.objective}`,
        presentation: AGENT_SESSION_THREAD_GOAL_PRESENTATION,
        threadGoal: { state: 'set', goal }
      },
      join
    }
  ]
}

export function buildMspTurnFailureStatusEvent(
  data: MspTurnCompleted,
  join: ProviderTimelineJoin
): ProviderTimelineEvent {
  const err = data.error
  const detail = err?.message || data.reason || 'Muse turn failed'
  const quotaResetsAt =
    typeof err?.quota?.resetsAtMs === 'number' ? err.quota.resetsAtMs : undefined
  const failureFact = err?.quota
    ? agentSessionFailureFact('usageLimitReached', {
        usageLimit: quotaResetsAt !== undefined ? { resetsAt: quotaResetsAt } : {},
        detail: providerDiagnostic(detail, 'person')
      })
    : err?.kind === 'authRequired'
      ? agentSessionFailureFact('notSignedIn', { detail: providerDiagnostic(detail, 'person') })
      : err?.kind === 'contextOverflow'
        ? agentSessionFailureFact('contextFull', { detail: providerDiagnostic(detail, 'person') })
        : data.finishReason === 'content_filter'
          ? agentSessionFailureFact('providerSafetyStopped', {
              detail: providerDiagnostic(detail, 'person')
            })
          : agentSessionFailureFact('providerResponseFailed', {
              detail: providerDiagnostic(detail, 'person')
            })
  const words = agentSessionFailureWords(failureFact, {
    surface: 'row',
    agentName: 'Muse Code'
  })
  return {
    type: 'item.update',
    item: `muse-turn-failure:${data.turnId}`,
    body: {
      kind: 'status',
      tone: 'error',
      ...words
    },
    join
  }
}

function itemEventType(
  method: 'item/started' | 'item/updated' | 'item/completed'
): 'item.open' | 'item.update' | 'item.close' {
  if (method === 'item/started') {
    return 'item.open'
  }
  return method === 'item/completed' ? 'item.close' : 'item.update'
}

function toolItemState(
  method: 'item/started' | 'item/updated' | 'item/completed',
  status: string | undefined
): 'running' | 'completed' | 'failed' {
  if (method !== 'item/completed') {
    return 'running'
  }
  return status === 'failed' || status === 'cancelled' ? 'failed' : 'completed'
}

function translateMspToolCall(input: {
  method: 'item/started' | 'item/updated' | 'item/completed'
  item: MspItem
  at: number
  join: ProviderTimelineJoin
  bufferedOutput: string | undefined
  onToolCompleted: (itemId: string) => void
  onToolPatch: (item: MspItem, patchRefId: string, join: ProviderTimelineJoin) => void
  onBackgroundTool: (item: MspItem, at: number) => void
}): ProviderTimelineEvent[] {
  const { method, item, at, join } = input
  if (item.background) {
    input.onBackgroundTool(item, at)
  }
  const outputText = item.visibleOutput ?? input.bufferedOutput
  if (method === 'item/completed') {
    input.onToolCompleted(item.itemId)
    if (item.patchRef?.id) {
      input.onToolPatch(item, item.patchRef.id, join)
    }
  }
  return [
    {
      type: itemEventType(method),
      item: `tool:${item.callId ?? item.itemId}`,
      body: {
        kind: 'tool-call',
        name: item.tool ?? 'tool',
        ...(item.bashTitle ? { title: item.bashTitle } : {}),
        input: safeParseMspArgs(item.args),
        ...(item.callId ? { callId: item.callId } : {}),
        state: toolItemState(method, item.status),
        ...(item.status === 'cancelled' ? { endedAs: 'interrupted' as const } : {}),
        ...(outputText !== undefined ? { output: journalPayload(outputText) } : {})
      },
      join
    }
  ]
}

function translateMspCompaction(
  method: 'item/started' | 'item/updated' | 'item/completed',
  item: MspItem,
  join: ProviderTimelineJoin
): ProviderTimelineEvent[] {
  if (method !== 'item/completed') {
    return [{ type: 'activity', text: 'Compacting conversation…' }]
  }
  const tokensNote =
    item.tokensBefore !== undefined && item.tokensAfter !== undefined
      ? ` (${item.tokensBefore.toLocaleString()} → ${item.tokensAfter.toLocaleString()} tokens)`
      : ''
  return [
    { type: 'activity', text: null },
    {
      type: 'item.close',
      item: `compaction:${item.itemId}`,
      body: {
        kind: 'status',
        text: `Context compacted${tokensNote}`,
        presentation: 'compaction'
      },
      join
    }
  ]
}

export function translateMspRootItem(input: {
  method: 'item/started' | 'item/updated' | 'item/completed'
  item: MspItem
  at: number
  join: ProviderTimelineJoin
  bufferedOutput: string | undefined
  onToolCompleted: (itemId: string) => void
  onToolPatch: (item: MspItem, patchRefId: string, join: ProviderTimelineJoin) => void
  onBackgroundTool: (item: MspItem, at: number) => void
  onSubagent: (item: MspItem, at: number) => ProviderTimelineEvent[]
  onWorkflow: (item: MspItem, at: number) => void
  onUserMessageCommand: (
    commandId: string,
    turnId: string | undefined,
    at: number
  ) => string | undefined
}): ProviderTimelineEvent[] {
  const { method, item, at, join } = input
  switch (item.kind) {
    case 'userMessage': {
      const clientMessageId = item.commandId
        ? input.onUserMessageCommand(item.commandId, item.turnId ?? undefined, at)
        : undefined
      return clientMessageId
        ? [{ type: 'input.accepted', clientMessageId, requestedAt: at, join }]
        : []
    }
    case 'agentMessage': {
      const key = `msg:${item.itemId}`
      if (method === 'item/completed') {
        return [
          { type: 'text.close', item: { id: key }, ...(item.text ? { text: item.text } : {}), join }
        ]
      }
      return item.text
        ? [{ type: 'text.delta', item: { id: key }, channel: 'assistant', text: item.text, join }]
        : []
    }
    case 'reasoning': {
      const key = `reasoning:${item.itemId}`
      const text = item.summary?.join('\n\n') ?? item.text
      if (method === 'item/completed') {
        return [{ type: 'text.close', item: { id: key }, ...(text ? { text } : {}), join }]
      }
      return text
        ? [{ type: 'text.delta', item: { id: key }, channel: 'reasoning', text, join }]
        : []
    }
    case 'toolCall':
      return translateMspToolCall(input)
    case 'compaction':
      return translateMspCompaction(method, item, join)
    case 'subagent':
      return input.onSubagent(item, at)
    case 'workflow':
      input.onWorkflow(item, at)
      return []
    case 'userShell':
      return [
        {
          type: itemEventType(method),
          item: `usershell:${item.itemId}`,
          body: {
            kind: 'tool-call',
            name: 'bash',
            input: { command: item.commandText ?? '' },
            state: toolItemState(method, item.status),
            ...(item.visibleOutput !== undefined
              ? { output: journalPayload(item.visibleOutput) }
              : {})
          },
          join
        }
      ]
    case 'systemNotice': {
      const text = item.text ?? item.fallbackText
      return text && method === 'item/completed'
        ? [
            {
              type: 'item.close',
              item: `notice:${item.itemId}`,
              body: { kind: 'status', text },
              join
            }
          ]
        : []
    }
    default:
      return []
  }
}
