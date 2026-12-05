// Stage bounded external-history catch-up without blocking provider open; agents supply only history/view logic.

import { setImmediate } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { agentSessionHostStatusBody } from '../../../../shared/agent-session/view/agent-session-host-status-rows'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionSinkBarrier
} from '../journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionHistoryJournal } from '../journal-ingress/structured-agent-session-journal-views'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { HistoryCatchUpPlan } from './structured-agent-session-history-catch-up-batch'

export {
  HISTORY_CATCH_UP_MAX_BYTES,
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  createHistoryCatchUpBatch,
  type ExpectedHistoryItem,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from './structured-agent-session-history-catch-up-batch'

export function continuedOutsideRecordId(anchor: string): string {
  return `continued-outside:${anchor}`
}

export function continuedOutsideNotice(rewound: boolean): AgentJournalItemBody {
  return agentSessionHostStatusBody(rewound ? 'continued-outside-rewound' : 'continued-outside')
}

export type HistoryCatchUpJournalView = { physicalCursor: AgentJournalCursor }

/** The journal moved under this attempt's read, so its plan is void. */
export class StaleHistoryError extends Error {
  constructor() {
    super('stale-history')
  }
}

/** A view certifies every named answer against physical progress, including context cuts. */
export async function captureHistoryCatchUpView<View>(
  history: StructuredAgentSessionHistoryJournal,
  read: (physicalCursor: AgentJournalCursor) => Promise<View>,
  signal?: AbortSignal
): Promise<View & HistoryCatchUpJournalView> {
  signal?.throwIfAborted()
  return await history.readInOrder(async () => {
    signal?.throwIfAborted()
    const physicalCursor = await history.reads.physicalCursor(signal)
    signal?.throwIfAborted()
    const view = await read(physicalCursor)
    signal?.throwIfAborted()
    const after = await history.reads.physicalCursor(signal)
    if (physicalCursor.epoch !== after.epoch || physicalCursor.sequence !== after.sequence) {
      throw new StaleHistoryError()
    }
    return { ...view, physicalCursor }
  })
}

export type HistoryCatchUpContext<View> = {
  /** Read journal lazily so empty provider history needs no journal scan. */
  view: () => Promise<View>
  history: StructuredAgentSessionHistoryJournal
  signal: AbortSignal
  deadline: number
  /** Enforce cancellation, deadline and current invocation before effects. */
  check: () => void
  yieldTurn: () => Promise<void>
  warn: (reason: string, error?: unknown) => void
}

/** `checked`: an explicit empty plan validated; `nothing`: no plan or coverage proof. */
export type HistoryCatchUpOutcome = 'committed' | 'checked' | 'nothing' | 'skipped'

const STALE_HISTORY_MAX_RETRIES = 2

/** Optional reconciliation never gates provider open; an abandoned invocation cannot later write. */
export async function runHistoryCatchUp<View extends HistoryCatchUpJournalView>(input: {
  agentName: string
  scope: string
  sessionId: string
  sink: StructuredAgentSessionEventSink
  signal?: AbortSignal
  assertCurrent?: () => void
  timeoutMs: number
  logger?: StructuredAgentSessionLogger
  readView: (history: StructuredAgentSessionHistoryJournal, signal: AbortSignal) => Promise<View>
  /** Several plans commit in order, each on its own (an import past one commit's bound). */
  prepare: (
    context: HistoryCatchUpContext<View>
  ) => Promise<HistoryCatchUpPlan | readonly HistoryCatchUpPlan[] | null>
}): Promise<HistoryCatchUpOutcome> {
  const controller = new AbortController()
  const permit = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  Atomics.store(permit, 0, 1)
  const revoke = () => Atomics.store(permit, 0, 0)
  controller.signal.addEventListener('abort', revoke, { once: true })
  const abort = () => controller.abort(input.signal?.reason)
  input.signal?.addEventListener('abort', abort, { once: true })
  if (input.signal?.aborted) {
    abort()
  }
  const deadline = Date.now() + input.timeoutMs
  const timer = setTimeout(() => controller.abort(new Error('catch-up-deadline')), input.timeoutMs)
  const check = () => {
    if (controller.signal.aborted || Date.now() >= deadline) {
      throw new Error('catch-up-cancelled')
    }
    input.assertCurrent?.()
  }
  const warn = (reason: string, error?: unknown) =>
    input.logger?.warn(`${input.agentName} chat did not catch up on turns made outside it`, {
      scope: input.scope,
      sessionId: input.sessionId,
      reason,
      ...(error === undefined ? {} : { error })
    })
  const { sink } = input
  // One commit: re-checked against the journal right before it writes.
  async function commitHistoryCatchUpPlan(
    history: StructuredAgentSessionHistoryJournal,
    plan: HistoryCatchUpPlan,
    expectedCursor: AgentJournalCursor
  ): Promise<'committed' | 'stale' | 'skipped'> {
    if (!sink.tryAppendTransition) {
      return 'skipped'
    }
    let resolved = false
    const admission = sink.tryAppendTransition({
      lifecycle: true,
      publish: true,
      beforeRun: () => {
        try {
          check()
          return sink.journalHistory?.() === history
        } catch {
          return false
        }
      },
      onResolved: (
        outcomes: readonly ({ kind: 'committed'; wrote: boolean } | { kind: 'dropped' })[]
      ) => {
        resolved = outcomes[0]?.kind === 'committed'
      },
      steps: [
        {
          kind: 'settlement',
          settlementId: plan.settlementId,
          reservedBytes: plan.reservedBytes,
          resolution: {
            kind: 'history-catch-up',
            expectedCursor,
            expectedItems: plan.expectedItems ?? [],
            mutations: plan.mutations,
            permit,
            deadline
          }
        }
      ]
    })
    if (!admission.accepted) {
      warn(admission.reason)
      return 'skipped'
    }
    // Bound commit barriers too; hung sinks cannot block provider open.
    const committed = await waitForPromiseWithSignal(
      sink.written?.() ?? Promise.resolve<StructuredAgentSessionSinkBarrier>({ ok: true }),
      controller.signal
    )
    if (!committed.ok) {
      warn('write-failed', committed.error)
      return 'skipped'
    }
    if (!resolved) {
      check()
      return 'stale'
    }
    return 'committed'
  }
  try {
    for (let attempt = 0; ; attempt++) {
      let wrote = false
      check()
      if (attempt > 0) {
        await setImmediate()
        check()
      }
      const written = await waitForPromiseWithSignal(
        sink.written?.() ?? Promise.resolve({ ok: true }),
        controller.signal
      )
      check()
      const history = sink.journalHistory?.()
      if (!history || !written.ok || !sink.tryAppendTransition) {
        return 'skipped'
      }
      let planned: Promise<View> | undefined
      const view = (): Promise<View> => (planned ??= input.readView(history, controller.signal))
      let stale = false
      try {
        const prepared = await waitForPromiseWithSignal(
          input.prepare({
            view,
            history,
            signal: controller.signal,
            deadline,
            check,
            yieldTurn: () => setImmediate(),
            warn
          }),
          controller.signal
        )
        check()
        if (!prepared) {
          return 'nothing'
        }
        const plans = 'settlementId' in prepared ? [prepared] : prepared
        for (const [index, plan] of plans.entries()) {
          // A later commit follows the one before it, with a turn between so main never waits long.
          if (index > 0) {
            await setImmediate()
            check()
          }
          const expectedCursor =
            plan.expectedCursor ??
            (index === 0
              ? (await waitForPromiseWithSignal(view(), controller.signal)).physicalCursor
              : await waitForPromiseWithSignal(
                  history.reads.physicalCursor(controller.signal),
                  controller.signal
                ))
          check()
          const outcome = await commitHistoryCatchUpPlan(history, plan, expectedCursor)
          if (outcome === 'stale') {
            stale = true
            break
          }
          if (outcome !== 'committed') {
            return outcome
          }
          wrote ||= plan.mutations.length > 0
        }
      } catch (error) {
        if (error instanceof StaleHistoryError) {
          check()
          stale = true
        } else {
          throw error
        }
      }
      if (!stale) {
        return wrote ? 'committed' : 'checked'
      }
      if (attempt >= STALE_HISTORY_MAX_RETRIES || wrote) {
        warn('stale-history')
        return 'skipped'
      }
    }
  } catch (error) {
    warn('import-skipped', error)
    return 'skipped'
  } finally {
    controller.abort()
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', abort)
  }
}
