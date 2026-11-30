import { setTimeout as delay } from 'node:timers/promises'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { readContextStructuredAgentSessionTurn } from '../observations/structured-agent-session-read-work'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { settleTakenStop } from './structured-agent-session-taken-stop-settle'

export const WORKER_INTERRUPT_GRACE_MS = 5_000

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
): Promise<Exclude<StructuredWorkerInterruptResult, { state: 'refused' }>> {
  const remaining = () => Math.max(0, stoppedAt + WORKER_INTERRUPT_GRACE_MS - Date.now())
  const waiting = ctx.adapter.awaitStoppedRequestEnd?.(
    ctx.sessionId,
    stoppedAt,
    WORKER_INTERRUPT_GRACE_MS
  )
  const worked = waiting ? await withTimeoutResult(waiting, remaining()) : undefined
  const readTurn = () => readContextStructuredAgentSessionTurn(ctx)
  const { activeTurnId } = await readTurn()
  if (worked?.ok && worked.value === true) {
    if (activeTurnId === turnId && !(await settleTakenStop(ctx, turnId))) {
      throw new Error('The provider stopped the turn, but Orca could not save its end.')
    }
    return { state: 'settled' }
  }

  const newerTurn = activeTurnId !== null && activeTurnId !== turnId
  if (newerTurn || (!waiting && activeTurnId === null)) {
    return { state: 'settled' }
  }

  await delay(remaining())
  const afterWait = (await readTurn()).activeTurnId
  if (afterWait !== turnId && (!waiting || afterWait !== null)) {
    return { state: 'settled' }
  }
  interrupt.requireCurrent()
  await stopChild()
  return { state: 'restarting', graceMs: WORKER_INTERRUPT_GRACE_MS }
}
