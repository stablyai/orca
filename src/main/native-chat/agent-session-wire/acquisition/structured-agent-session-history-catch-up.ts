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
import {
  StaleHistoryError,
  type HistoryCatchUpPlan
} from './structured-agent-session-history-catch-up-batch'

export {
  HISTORY_CATCH_UP_MAX_BYTES,
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  createHistoryCatchUpBatch,
  StaleHistoryError,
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

/** A view certifies every named answer against physical progress, including context cuts. */
export async function captureHistoryCatchUpView<View>(
  history: StructuredAgentSessionHistoryJournal,
  read: (physicalCursor: AgentJournalCursor) => Promise<View>,
  signal?: AbortSignal,
  options?: { keepOrder?: boolean }
): Promise<View & HistoryCatchUpJournalView> {
  signal?.throwIfAborted()
  const capture = async (): Promise<View & HistoryCatchUpJournalView> => {
    const firstCursor = async () => {
      signal?.throwIfAborted()
      return await history.reads.physicalCursor(signal)
    }
    const physicalCursor = options?.keepOrder
      ? await firstCursor()
      : await history.readInOrder(firstCursor)
    signal?.throwIfAborted()
    const view = await read(physicalCursor)
    signal?.throwIfAborted()
    const after = await history.reads.physicalCursor(signal)
    if (physicalCursor.epoch !== after.epoch || physicalCursor.sequence !== after.sequence) {
      throw new StaleHistoryError()
    }
    return { ...view, physicalCursor }
  }
  // Keep chat order across the read when the caller delivers view leads before commit.
  return options?.keepOrder ? await history.readInOrder(capture) : await capture()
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
type HistoryCatchUpOutcome = 'committed' | 'checked' | 'nothing' | 'skipped'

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
  rethrowError?: (error: unknown) => boolean
  logger?: StructuredAgentSessionLogger
  readView: (history: StructuredAgentSessionHistoryJournal, signal: AbortSignal) => Promise<View>
  /** Recheck provider-specific admission against the cursor used for each later commit. */
  canContinue?: (initial: View, next: View) => boolean
  /** Runs again when the journal moved before anything landed, so it resets what it captured.
   *  Several plans commit in order, each on its own (an import past one commit's bound). */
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
  timer.unref?.()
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
  let landed = false
  let committedCursor: AgentJournalCursor | undefined
  // One commit: re-checked against the journal right before it writes.
  async function commitHistoryCatchUpPlan(
    history: StructuredAgentSessionHistoryJournal,
    plan: HistoryCatchUpPlan,
    expectedCursor: AgentJournalCursor
  ): Promise<'committed' | 'skipped'> {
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
      onResolved: ([outcome], result) => {
        resolved = outcome?.kind === 'committed'
        // The public cursor masks the physical epoch after a context cut.
        if (outcome?.kind === 'committed') {
          landed = true
          committedCursor = outcome.wrote
            ? result?.cursor && { epoch: expectedCursor.epoch, sequence: result.cursor.sequence }
            : expectedCursor
          plan.onCommitted?.()
        }
      },
      steps: [
        {
          kind: 'settlement',
          settlementId: plan.settlementId,
          reservedBytes: plan.reservedBytes,
          resolution: {
            kind: 'history-catch-up',
            expectedCursor,
            codexHelperQueue: plan.codexHelperQueue,
            expectedItems: plan.expectedItems ?? [],
            serializedMutations: plan.serializedMutations,
            toolTurns: plan.toolTurns,
            ...(plan.compacted ? { compacted: plan.compacted } : {}),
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
      if (input.rethrowError?.(committed.error)) {
        throw committed.error
      }
      warn('write-failed', committed.error)
      return 'skipped'
    }
    if (!resolved) {
      throw new StaleHistoryError()
    }
    return 'committed'
  }
  async function attemptCatchUp(): Promise<HistoryCatchUpOutcome> {
    check()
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
    let wrote = false
    for (const [index, plan] of plans.entries()) {
      // A later commit follows the one before it, with a turn between so main never waits long.
      if (index > 0) {
        await setImmediate()
        check()
      }
      // A split snapshot cannot adopt writes made by another producer between commits.
      if (plan.followPreviousCommit && !committedCursor) {
        warn('missing-history-cursor')
        return 'skipped'
      }
      let expectedCursor = plan.followPreviousCommit ? committedCursor : plan.expectedCursor
      if (index > 0 && input.canContinue) {
        const initial = await waitForPromiseWithSignal(view(), controller.signal)
        const next = await waitForPromiseWithSignal(
          input.readView(history, controller.signal),
          controller.signal
        )
        if (!input.canContinue(initial, next)) {
          return 'skipped'
        }
        expectedCursor ??= next.physicalCursor
      }
      expectedCursor ??=
        index === 0
          ? (await waitForPromiseWithSignal(view(), controller.signal)).physicalCursor
          : await waitForPromiseWithSignal(
              history.reads.physicalCursor(controller.signal),
              controller.signal
            )
      check()
      const outcome = await commitHistoryCatchUpPlan(history, plan, expectedCursor)
      if (outcome !== 'committed') {
        return outcome
      }
      wrote ||= plan.serializedMutations.length > 0
    }
    return wrote ? 'committed' : 'checked'
  }
  try {
    for (let retries = 0; ; retries++) {
      try {
        return await attemptCatchUp()
      } catch (error) {
        // Once a commit landed, a new read would plan over this import's own writes.
        if (
          !(error instanceof StaleHistoryError) ||
          landed ||
          retries === STALE_HISTORY_MAX_RETRIES
        ) {
          throw error
        }
      }
      await setImmediate()
    }
  } catch (error) {
    if (input.rethrowError?.(error)) {
      throw error
    }
    if (error instanceof StaleHistoryError) {
      warn('stale-history')
    } else {
      warn('import-skipped', error)
    }
    return 'skipped'
  } finally {
    controller.abort()
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', abort)
  }
}
