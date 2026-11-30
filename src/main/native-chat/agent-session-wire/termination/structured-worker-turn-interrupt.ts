import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { readContextStructuredAgentSessionTurn } from '../observations/structured-agent-session-read-work'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { settleTakenStop } from './structured-agent-session-taken-stop-settle'

export const WORKER_INTERRUPT_GRACE_MS = 5_000
const FALLBACK_READ_MS = 1_000
export const WORKER_INTERRUPT_MINIMUM_MS = WORKER_INTERRUPT_GRACE_MS + FALLBACK_READ_MS

export type StructuredWorkerInterruptResult =
  | { state: 'settled' }
  | { state: 'restarting'; graceMs: number }
  | { state: 'refused'; message: string }

export type StructuredWorkerInterrupt = {
  beforeInterrupt: () => void
  signal: AbortSignal
  requireCurrent: () => void
  onResult: (result: StructuredWorkerInterruptResult) => void
}

/** Leave a responsive provider attached. Reuse Stop teardown for work that outlasts the grace. */
export async function finishStructuredWorkerInterrupt(
  ctx: AgentSessionTurnContext,
  { turnId, stoppedAt }: { turnId: string; stoppedAt: number },
  stopChild: () => Promise<void>,
  interrupt: StructuredWorkerInterrupt
): Promise<StructuredWorkerInterruptResult> {
  const remaining = () => Math.max(0, stoppedAt + WORKER_INTERRUPT_GRACE_MS - Date.now())
  const waiting = ctx.adapter.awaitStoppedRequestEnd?.(
    ctx.sessionId,
    stoppedAt,
    WORKER_INTERRUPT_GRACE_MS
  )
  const worked = waiting ? await withTimeoutResult(waiting, remaining()) : undefined
  if (worked?.ok && worked.value === true) {
    if (!(await settleTakenStop(ctx, turnId))) {
      throw new Error('The provider stopped the turn, but Orca could not save its end.')
    }
    return { state: 'settled' }
  }

  if (remaining() > 0) {
    const early = await readInterruptTurn(ctx, interrupt.signal)
    if (early.ok && early.value.activeTurnId !== turnId) {
      return { state: 'settled' }
    }
    await delay(remaining())
  }
  const answer = await readInterruptTurn(ctx, interrupt.signal)
  if (!answer.ok) {
    return {
      state: 'refused',
      message: `Orca could not verify the current turn within ${FALLBACK_READ_MS / 1_000} second after the interrupt grace.`
    }
  }
  if (answer.value.activeTurnId !== turnId) {
    return { state: 'settled' }
  }
  interrupt.signal.throwIfAborted()
  interrupt.requireCurrent()
  await stopChild()
  return { state: 'restarting', graceMs: WORKER_INTERRUPT_GRACE_MS }
}

function readInterruptTurn(ctx: AgentSessionTurnContext, budget: AbortSignal) {
  // Hold the writer for one short read so unrelated output cannot invalidate every snapshot.
  const signal = AbortSignal.any([budget, AbortSignal.timeout(FALLBACK_READ_MS)])
  const readWork = ctx.readWork
  return withTimeoutResult(
    ctx.journal.readInOrder(async () => {
      signal.throwIfAborted()
      return waitForPromiseWithSignal(
        readContextStructuredAgentSessionTurn({
          readWork: readWork && ((operation) => readWork(operation, signal))
        }),
        signal
      )
    }),
    FALLBACK_READ_MS
  )
}
