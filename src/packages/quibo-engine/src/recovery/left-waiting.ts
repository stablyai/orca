import { EngineError, type Actor, type EngineContext, type Id } from '../contracts'
import { settleLeftWaits } from '../dispatcher/left-waits'

/**
 * Agents an earlier engine left waiting for a person. Read once: this engine follows its own, and
 * a ticket that is open again is settled by its next run.
 */
export function createLeftWaiting(context: EngineContext, engineActor: () => Actor) {
  let left: Set<Id> | undefined

  /** Whether this ticket needs another look. */
  const look = async (ticketId: Id): Promise<boolean> => {
    if (context.dispatcher.isRunning(ticketId)) {
      return false
    }
    const ticket = await context.tickets.get(engineActor(), ticketId)
    if (ticket.status === 'needs-owner') {
      // Does nothing until the lease has lapsed: another engine may still be renewing it.
      await context.dispatcher.adopt(ticket)
      return !context.dispatcher.isRunning(ticketId)
    }
    if (ticket.status !== 'cancelled' && ticket.status !== 'done') {
      return false
    }
    // Before the stop: a stopped session no longer counts as waiting.
    const settled = await settleLeftWaits(context, engineActor(), ticket)
    for (const session of ticket.status === 'cancelled' ? settled : []) {
      await context.runner
        .stop(session)
        .catch((error: unknown) =>
          console.error(`[recovery] could not stop the agent of ticket ${ticket.number}`, error)
        )
    }
    return false
  }

  return async (): Promise<void> => {
    left ??= new Set(
      (await context.runner.sessions())
        .filter((session) => session.waiting)
        .map((session) => session.ticketId)
    )
    for (const ticketId of left) {
      try {
        if (!(await look(ticketId))) {
          left.delete(ticketId)
        }
      } catch (error) {
        if (error instanceof EngineError && error.code === 'claim-lost') {
          left.delete(ticketId)
        } else {
          console.error(`[recovery] could not pick up waiting ticket ${ticketId}`, error)
        }
      }
    }
  }
}
