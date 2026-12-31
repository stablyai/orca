// Translate Muse MSP items, plans, goals, diffs, and turn failures.

import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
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
import { normalizeNativeChatTaskList } from '#shared/native-chat/input/task-lists/native-chat-task-list'
import { ACP_STANDARD_PLAN_ID } from '#shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { safeParseMspArgs } from './msp-subagent-stream'
import { isMspRecord, mspGoalSchema, type MspItem, type MspTurnCompleted } from './msp-protocol'

export function mapMspTodoStatus(raw: string): 'pending' | 'in_progress' | 'completed' | 'skipped' {
  if (raw === 'inProgress' || raw === 'in_progress') {
    return 'in_progress'
  }
  if (raw === 'completed') {
    return 'completed'
  }
  if (raw === 'cancelled') {
    return 'skipped'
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

export type MuseMspTimelineCallbacks = {
  onTurnStarted?: (turnId: string, at: number) => void
  onTurnEnded?: (turnId: string, terminal: string, at: number) => void
  onCommandAccepted?: (commandId: string, turnId: string | undefined, at: number) => void
  onModelChanged?: (modelId: string) => void
  onEffortChanged?: (effort: string) => void
  onApprovalModeChanged?: (mode: string | undefined) => void
  onNameChanged?: (name: string) => void
  onSkillsChanged?: () => void
  onViewCursor?: (cursor: string) => void
  onViewGap?: (after: string | undefined, next: string | undefined, replay: MspViewReplay) => void
  onAsyncEvents: (events: ProviderTimelineEvent[]) => void
}

type MspViewReplay = (method: string, params: unknown, cursor?: string) => void
export type MspViewPage = { order: number; join: ProviderTimelineJoin; cursor?: string }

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
  return steps.length ||
    record.items.every((item) => isMspRecord(item) && typeof item.text === 'string')
    ? steps
    : null
}

export class MspTodoLists {
  private serial = 0
  private latest = 0
  private pending?: { item: string; turn?: string; order: number; fallback?: ProviderTimelineEvent }
  private lastUnkeyed?: { turn?: string; steps: NonNullable<ReturnType<typeof todoSteps>> }

  replay(
    join: ProviderTimelineJoin,
    dispatch: (method: string, params: unknown, page: MspViewPage) => ProviderTimelineEvent[],
    emit: (events: ProviderTimelineEvent[]) => void
  ): MspViewReplay {
    // Only turn boundaries in the page itself should move a replayed list to a different turn.
    const thread = { thread: join.thread, scope: AGENT_JOURNAL_THREAD_SCOPE }
    const page: MspViewPage = { order: ++this.serial, join: join.turn ? join : thread }
    return (method, params, cursor) => {
      page.cursor = cursor
      const events = dispatch(method, params, page)
      for (const event of events) {
        if (event.type === 'turn.open') {
          page.join = event.turn ? { thread: join.thread, turn: event.turn } : thread
        } else if (event.type === 'turn.end' && event.turn === page.join.turn) {
          page.join = thread
        }
      }
      if (events.length) {
        emit(events)
      }
    }
  }

  release(events: ProviderTimelineEvent[] = []): ProviderTimelineEvent[] {
    if (this.pending?.fallback) {
      events.push(this.pending.fallback)
    }
    this.pending = undefined
    return events
  }

  afterTurn(events: ProviderTimelineEvent[]): ProviderTimelineEvent[] {
    const tool = this.pending
    if (tool && events.some((event) => event.type === 'turn.end' && event.turn === tool.turn)) {
      this.release(events)
    }
    return events
  }

  noteItem(events: ProviderTimelineEvent[], page?: MspViewPage): void {
    const event = events[0]
    if (
      event?.type !== 'item.open' &&
      event?.type !== 'item.update' &&
      event?.type !== 'item.close'
    ) {
      return
    }
    const { body } = event
    if (
      body.kind !== 'tool-call' ||
      (page && page.order < Math.max(this.latest, this.pending?.order ?? 0))
    ) {
      return
    }
    const list = body.state === 'failed' ? null : normalizeNativeChatTaskList(body.name, body.input)
    if (!list || (body.state === 'running' && !list.tasks.length)) {
      if (this.pending?.item === event.item) {
        this.release(events)
      }
      return
    }
    const order = page?.order ?? ++this.serial
    if (body.state === 'running') {
      this.pending = {
        item: event.item,
        turn: event.join?.turn,
        order,
        fallback: this.pending?.fallback
      }
    } else {
      this.latest = order
      this.pending = undefined
    }
    this.lastUnkeyed = undefined
  }

  translate(
    record: Record<string, unknown> | null,
    join: ProviderTimelineJoin,
    at: number,
    page?: MspViewPage
  ): ProviderTimelineEvent[] {
    // A delayed page must not undo a newer plan or clear.
    if (page && page.order < this.latest) {
      return []
    }
    const steps = todoSteps(record)
    if (!steps) {
      return []
    }
    const serial = ++this.serial
    this.latest = page?.order ?? serial
    // A cursor identifies replays. Without one, fold only consecutive identical lists in this turn.
    const view = page?.cursor ?? record?.viewCursor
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
    const snapshotKey = keyed ? `view:${view}` : `${at}:${serial}`
    const event: ProviderTimelineEvent = {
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
    // A live tool hides a recovered list only while it can still succeed.
    if (this.pending && this.pending.order > this.latest) {
      this.pending.fallback = event
      return []
    }
    this.pending = undefined
    this.lastUnkeyed = keyed ? undefined : { turn: join.turn, steps }
    return [event]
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
