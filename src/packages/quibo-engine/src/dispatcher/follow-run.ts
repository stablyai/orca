import type { EngineContext, Id } from '../contracts'
import type { ClaimedRun, WaitingOn } from './claimed-run'
import { runClaimedTicket } from './run-claimed-ticket'

export type InFlight = {
  waitingOn: WaitingOn
  started: Promise<void>
  done: Promise<void>
}

export type ClaimedTicket = Pick<
  ClaimedRun,
  'actor' | 'ticket' | 'claim' | 'project' | 'steps' | 'readopt'
>

/** Runs a claimed ticket in the background, tracked until it closes. */
export function followRun(
  context: EngineContext,
  inFlight: Map<Id, InFlight>,
  claimed: ClaimedTicket,
  engine: Pick<ClaimedRun, 'pollMs' | 'isStopping' | 'messages'>
): void {
  const { id } = claimed.ticket
  let reportStarted = () => {}
  const started = new Promise<void>((resolve) => {
    reportStarted = resolve
  })
  const entry: InFlight = { waitingOn: null, started, done: Promise.resolve() }
  inFlight.set(id, entry)
  entry.done = runClaimedTicket(context, {
    ...claimed,
    ...engine,
    reportStarted,
    setWaitingOn: (waitingOn) => {
      entry.waitingOn = waitingOn
    }
  })
    .catch((error: unknown) => console.error('[dispatcher] run could not be closed', error))
    .finally(() => inFlight.delete(id))
}
