import type {
  BotBudgetSourceEvidence,
  BotBudgetTokenCounts
} from '../../../../shared/bots/bot-daily-budget'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionSinkAdmission
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type {
  CodexJournalItemNotification,
  CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import { CODEX_TOKEN_USAGE_METHOD } from '../background-work/codex-subagent-activity'
import type { createCodexJournalTranslatorWriters } from './codex-structured-journal-translation-writers'

const accepted: StructuredAgentSessionSinkAdmission = { accepted: true }

function counts(value: unknown): BotBudgetTokenCounts | null {
  const row = readRecord(value)
  // Older Codex versions do not report cache writes.
  const cacheWrite = row.cacheWriteInputTokens ?? 0
  const values = [row.inputTokens, row.cachedInputTokens, row.outputTokens, cacheWrite]
  if (
    !values.every(
      (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ) ||
    Number(row.cachedInputTokens) > Number(row.inputTokens)
  ) {
    return null
  }
  return {
    input: Number(row.inputTokens),
    cachedInput: Number(row.cachedInputTokens),
    output: Number(row.outputTokens),
    cacheWrite: Number(cacheWrite),
    cacheWrite1h: 0
  }
}

type BudgetFrame = {
  threadId: string
  turnId: string | null
  scope: AgentJournalTurnScope
  params: unknown
  observedAt: number
  primary: boolean
  model?: string
}

type BudgetFrameLookup = {
  primary?: () => string | null
  current: (threadId: string) => string | null
  scope: (threadId: string, turnId: string | null) => AgentJournalTurnScope
  model?: (threadId: string, turnId: string | null) => string | undefined
  now?: () => number
}

export function createCodexBotBudgetMeter(
  deps: CodexJournalTranslatorDeps,
  writers: Pick<
    ReturnType<typeof createCodexJournalTranslatorWriters>,
    'activeTurns' | 'attributionFor'
  >
): CodexBotBudgetMeter {
  return new CodexBotBudgetMeter(deps.sink, deps.budgetMeter === true, {
    primary: deps.primaryThreadId,
    current: (threadId) => writers.activeTurns.current(threadId),
    scope: (threadId, turnId) => writers.attributionFor(threadId, turnId).turnScope,
    model: deps.budgetModel,
    now: deps.now
  })
}

export class CodexBotBudgetMeter {
  private freshThread: string | null = null
  private acquisitionObserved = false
  private readonly witnessed = new Set<string>()
  private readonly unqualified = new Set<string>()

  constructor(
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly live: boolean,
    private readonly lookup?: BudgetFrameLookup
  ) {}

  before(event: CodexJournalItemNotification): StructuredAgentSessionSinkAdmission {
    if (!this.lookup) {
      return accepted
    }
    const turnId = readCodexTurnId(event.params) ?? this.lookup.current(event.threadId)
    const input = {
      ...event,
      turnId,
      scope: this.lookup.scope(event.threadId, turnId),
      observedAt: event.observedAt ?? this.lookup.now?.() ?? Date.now(),
      primary: event.threadId === this.lookup.primary?.(),
      model: this.lookup.model?.(event.threadId, turnId)
    }
    const admission = this.observe(input)
    return admission.accepted && event.method === CODEX_TOKEN_USAGE_METHOD
      ? this.record(input)
      : admission
  }

  startsAtZero(threadId: string): void {
    this.freshThread = threadId
  }

  sourceEvidence(threadId: string | null): BotBudgetSourceEvidence | null {
    return this.live && threadId && (this.freshThread === threadId || this.acquisitionObserved)
      ? {
          provider: 'codex',
          sourceId: threadId,
          ...(this.freshThread === threadId ? { startsAtZero: true as const } : {})
        }
      : null
  }

  observe(input: BudgetFrame & { method: string }): StructuredAgentSessionSinkAdmission {
    if (
      !this.live ||
      !this.sink.recordBudgetUsage ||
      input.scope.kind !== 'turn' ||
      !input.turnId
    ) {
      return accepted
    }
    const key = JSON.stringify([input.threadId, input.turnId])
    const root = readRecord(input.params)
    const item = readRecord(root.item)
    if (input.method === 'turn/started' || input.method === 'item/started') {
      if (
        input.method === 'turn/started' ||
        item.type === 'agentMessage' ||
        item.type === 'reasoning'
      ) {
        this.acquisitionObserved = false
        this.witnessed.delete(key)
        return this.sink.recordBudgetUsage({
          provider: 'codex',
          mode: 'incomplete',
          sourceId: input.threadId,
          eventId: JSON.stringify([input.turnId, input.method, item.id ?? 'turn']),
          turnItemId: input.scope.turnItemId,
          occurredAt: input.observedAt,
          model: input.model ?? null
        })
      }
      if (item.type === 'collabAgentToolCall') {
        this.unqualified.add(key)
      }
    }
    if (input.method === 'error') {
      this.acquisitionObserved = false
      this.unqualified.add(key)
    }
    if (input.method !== 'turn/completed') {
      return accepted
    }
    const turn = readRecord(root.turn)
    const complete =
      input.primary &&
      turn.status === 'completed' &&
      this.witnessed.has(key) &&
      !this.unqualified.has(key)
    const admission = this.sink.recordBudgetUsage({
      provider: 'codex',
      mode: complete ? 'complete' : 'incomplete',
      sourceId: input.threadId,
      eventId: JSON.stringify([input.turnId, 'ended']),
      turnItemId: input.scope.turnItemId,
      occurredAt: input.observedAt,
      model: input.model ?? null
    })
    if (admission.accepted) {
      this.acquisitionObserved = complete
      this.witnessed.delete(key)
      this.unqualified.delete(key)
    }
    return admission
  }

  record(input: BudgetFrame): StructuredAgentSessionSinkAdmission {
    if (!this.live || !this.sink.recordBudgetUsage || input.scope.kind !== 'turn') {
      return accepted
    }
    const key = JSON.stringify([input.threadId, input.turnId])
    const usage = readRecord(readRecord(input.params).tokenUsage)
    const total = counts(usage.total)
    const last = counts(usage.last)
    const eventId = JSON.stringify([input.turnId, usage.total])
    if (!total || !last || !input.primary) {
      this.witnessed.delete(key)
      return this.sink.recordBudgetUsage({
        provider: 'codex',
        sourceId: input.threadId,
        eventId,
        turnItemId: input.scope.turnItemId,
        occurredAt: input.observedAt,
        model: null,
        mode: 'checkpoint',
        costMicrousd: null,
        resultIndex: null,
        complete: false
      })
    }
    const admission = this.sink.recordBudgetUsage({
      provider: 'codex',
      sourceId: input.threadId,
      eventId,
      turnItemId: input.scope.turnItemId,
      occurredAt: input.observedAt,
      model: input.model ?? 'unknown',
      mode: 'cumulative',
      tokens: total,
      lastTokens: last,
      complete: false,
      ...(this.freshThread === input.threadId ? { sourceStartsAtZero: true as const } : {})
    })
    if (admission.accepted) {
      this.witnessed.add(key)
      if (this.freshThread === input.threadId) {
        this.freshThread = null
      }
    }
    return admission
  }
}
