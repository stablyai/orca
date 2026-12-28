import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type {
  BotBudgetSourceEvidence,
  BotDailyBudgetStatus
} from '../../../../shared/bots/bot-daily-budget'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import {
  botBudgetAdmissionRefusal,
  isBotBudgetAdmissionRefusal
} from '../../../../shared/bots/bot-budget-refusal'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import type { JournalHandoverInput } from '../../agent-session-journal/journal-store-contracts'
import type { AgentSessionHandoverContext } from '../host/structured-agent-session-host-types'
import { markStructuredAgentSessionInputUnadmitted } from './structured-agent-session-handing-over'
import type { StructuredAgentSessionAcquireReason } from './structured-agent-session-input-admission'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentSessionRefusalReference,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

/** Proven unwritten input waits without acquiring another provider or account. */
export class StructuredAgentSessionBudgetBlocked extends StructuredAgentSessionInputNotAdmitted {
  constructor(
    readonly status: BotDailyBudgetStatus,
    readonly clientMessageId: string,
    readonly refusal: AgentSessionWireRefusal | null = botBudgetAdmissionRefusal(status)?.refusal ??
      null
  ) {
    super()
  }
}

export async function readStructuredAgentSessionBudget(
  journal: SqlAgentSessionJournal,
  clientMessageId: string,
  source?: BotBudgetSourceEvidence | null
): Promise<BotDailyBudgetStatus | null> {
  const { value } = await journal.write({ kind: 'budget-check', clientMessageId, source })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: budget-check returns its typed status or null for an input without a bot owner.
  return value as BotDailyBudgetStatus | null
}

export function structuredAgentSessionBudgetBlocked(
  status: BotDailyBudgetStatus | null
): status is BotDailyBudgetStatus {
  return status !== null && status.reason !== 'disabled' && status.reason !== 'available'
}

export async function assertStructuredAgentSessionBudget(
  journal: SqlAgentSessionJournal,
  clientMessageId: string,
  source?:
    | BotBudgetSourceEvidence
    | null
    | (() => BotBudgetSourceEvidence | null | Promise<BotBudgetSourceEvidence | null>),
  signal?: AbortSignal
): Promise<void> {
  if (typeof source === 'function') {
    const current = await readStructuredAgentSessionBudget(journal, clientMessageId)
    if (current === null) {
      return
    }
    if (structuredAgentSessionBudgetBlocked(current)) {
      throw new StructuredAgentSessionBudgetBlocked(current, clientMessageId)
    }
    try {
      source = await waitForPromiseWithSignal(Promise.resolve(source()), signal)
    } catch (error) {
      // Stop or close ended the wait; the caller settles the unwritten send.
      if (signal?.aborted) {
        return
      }
      throw error
    }
  }
  const status = await readStructuredAgentSessionBudget(journal, clientMessageId, source)
  if (structuredAgentSessionBudgetBlocked(status)) {
    throw new StructuredAgentSessionBudgetBlocked(status, clientMessageId)
  }
}

export async function rethrowStructuredAgentSessionBudgetRefusal(
  journal: SqlAgentSessionJournal,
  clientMessageId: string,
  error: unknown
): Promise<never> {
  if (isBotBudgetAdmissionRefusal(error)) {
    const status = await readStructuredAgentSessionBudget(journal, clientMessageId)
    if (status) {
      throw new StructuredAgentSessionBudgetBlocked(status, clientMessageId, error.refusal)
    }
  }
  throw error
}

export function normalizeBudgetHandoverFailure(
  body: AgentJournalMessageItem,
  error: unknown
): unknown {
  if (!(error instanceof StructuredAgentSessionBudgetBlocked) || body.origin !== 'automation-run') {
    return error
  }
  const refusal = error.refusal
  return refusal
    ? new StructuredAgentSessionInputNotAdmitted({
        state: 'rejected',
        ...agentSessionFailureWords(
          agentSessionFailureFact('startFailed', {
            refusal: agentSessionRefusalReference(refusal),
            neverReachedAgent: true
          }),
          { surface: 'rejection' }
        )
      })
    : error
}

export async function refuseScheduledBudgetBeforeHandover(
  journal: SqlAgentSessionJournal,
  error: StructuredAgentSessionBudgetBlocked,
  fence: number
): Promise<boolean> {
  const outcome = await readScheduledBudgetFailure(journal, error)
  if (!outcome) {
    return false
  }
  await journal.resolveDispatch({ clientMessageId: error.clientMessageId, fence, ...outcome })
  return true
}

async function readScheduledBudgetFailure(
  journal: SqlAgentSessionJournal,
  error: StructuredAgentSessionBudgetBlocked
) {
  const body = await journal.reads.itemBody(agentJournalSubmissionKey(error.clientMessageId))
  if (body?.kind !== 'message') {
    return null
  }
  const failure = normalizeBudgetHandoverFailure(body, error)
  return failure instanceof StructuredAgentSessionInputNotAdmitted
    ? (failure.outcome ?? null)
    : null
}

export async function assertHandoverBudget(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  signal?: AbortSignal
): Promise<void> {
  return assertStructuredAgentSessionBudget(
    ctx.journal,
    clientMessageId,
    () => ctx.adapter.budgetCoverage?.(ctx.sessionId) ?? null,
    signal
  )
}

export function structuredAgentSessionBudgetRetryDelay(status: BotDailyBudgetStatus): number {
  return Math.min(60_000, Math.max(1_000, (status.resetsAt ?? Date.now() + 60_000) - Date.now()))
}

export async function prepareBudgetCheckedHandover(
  journal: SqlAgentSessionJournal,
  input: JournalHandoverInput
) {
  try {
    return await journal.prepareHandover(input)
  } catch (error) {
    return rethrowStructuredAgentSessionBudgetRefusal(journal, input.clientMessageId, error)
  }
}

export class StructuredAgentSessionBudgetRetries {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(private readonly wake: (sessionId: string) => void) {}
  async parkDelivery<T>(
    sessionId: string,
    error: StructuredAgentSessionBudgetBlocked,
    deps: Pick<StructuredAgentSessionDeliveryLoopDeps, 'sessions' | 'conversationFence' | 'logger'>,
    park: () => T
  ): Promise<T> {
    const journal = deps.sessions.get(sessionId)?.journal
    try {
      if (
        journal &&
        (await refuseScheduledBudgetBeforeHandover(
          journal,
          error,
          deps.conversationFence(sessionId)
        ))
      ) {
        return park()
      }
    } catch (failure) {
      // The timed park below retries the refusal.
      deps.logger.warn('recording a budget refusal failed', {
        scope: 'delivery-loop-budget',
        sessionId,
        error: failure
      })
    }
    return this.park(sessionId, error.status, park)
  }
  dispose(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }
  cancel(sessionId: string): void {
    const timer = this.timers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
    }
    this.timers.delete(sessionId)
  }
  park<T>(sessionId: string, status: BotDailyBudgetStatus, park: () => T): T {
    this.cancel(sessionId)
    const timer = setTimeout(() => {
      this.timers.delete(sessionId)
      this.wake(sessionId)
    }, structuredAgentSessionBudgetRetryDelay(status))
    timer.unref()
    this.timers.set(sessionId, timer)
    return park()
  }
}

export async function waitForBudgetBlockedHandover(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  owner: () => void,
  error: StructuredAgentSessionBudgetBlocked,
  current: () => boolean,
  signal?: AbortSignal
): Promise<void> {
  markStructuredAgentSessionInputUnadmitted(ctx.journal, clientMessageId, owner, true, signal)
  ctx.workChanged?.()
  await waitForStructuredAgentSessionBudget({
    journal: ctx.journal,
    clientMessageId,
    status: error.status,
    source: () => ctx.adapter.budgetCoverage?.(ctx.sessionId) ?? null,
    current,
    signal
  })
}

export async function continueBudgetCheckedHandover(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  owner: () => void,
  current: () => boolean,
  prepare: (fence: number) => Promise<unknown>,
  reason: StructuredAgentSessionAcquireReason,
  signal?: AbortSignal
) {
  if (!ctx.continueInput) {
    throw new StructuredAgentSessionInputNotAdmitted(undefined, reason)
  }
  for (;;) {
    try {
      return await ctx.continueInput(
        signal,
        async (fence) => {
          await prepare(fence)
        },
        reason
      )
    } catch (error) {
      if (!(error instanceof StructuredAgentSessionBudgetBlocked)) {
        throw error
      }
      const outcome = await readScheduledBudgetFailure(ctx.journal, error)
      if (outcome) {
        return { kind: 'failed' as const, fence: ctx.fence, outcome }
      }
      await waitForBudgetBlockedHandover(ctx, clientMessageId, owner, error, current, signal)
    }
  }
}

/** The live handover retains its unwritten proof; Stop and close interrupt this wait. */
export async function waitForStructuredAgentSessionBudget(input: {
  journal: SqlAgentSessionJournal
  clientMessageId: string
  status: BotDailyBudgetStatus
  source: () => BotBudgetSourceEvidence | null | Promise<BotBudgetSourceEvidence | null>
  current: () => boolean
  signal?: AbortSignal
}): Promise<void> {
  let status: BotDailyBudgetStatus | null = input.status
  while (structuredAgentSessionBudgetBlocked(status) && input.current() && !input.signal?.aborted) {
    try {
      await delay(structuredAgentSessionBudgetRetryDelay(status), undefined, {
        signal: input.signal,
        ref: false
      })
    } catch (error) {
      if (input.signal?.aborted) {
        return
      }
      throw error
    }
    if (!input.current() || input.signal?.aborted) {
      return
    }
    try {
      const source = await waitForPromiseWithSignal(Promise.resolve(input.source()), input.signal)
      if (!input.current() || input.signal?.aborted) {
        return
      }
      status = await readStructuredAgentSessionBudget(input.journal, input.clientMessageId, source)
    } catch (error) {
      if (input.signal?.aborted) {
        return
      }
      throw error
    }
  }
}
