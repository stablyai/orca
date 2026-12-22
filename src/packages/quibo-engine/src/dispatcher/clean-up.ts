import {
  EngineError,
  type Actor,
  type Claim,
  type EngineContext,
  type RunSession,
  type Ticket
} from '../contracts'

/** Does nothing when someone else holds the ticket by now. */
export async function releaseClaim(
  context: EngineContext,
  actor: Actor,
  claim: Claim
): Promise<void> {
  try {
    // Renewed first: only a live claim can be released.
    await context.claims.renew(actor, claim)
    await context.claims.release(actor, claim)
  } catch (error) {
    if (!(error instanceof EngineError && error.code === 'claim-lost')) {
      throw error
    }
  }
}

/** The ticket is done whatever happens here; the reconciler retries and flags kept work. */
export async function cleanUp(
  context: EngineContext,
  ticket: Ticket,
  session: RunSession | null
): Promise<void> {
  try {
    // Without one, only person steps were left after a restart: the agents ran before it.
    const sessions = session
      ? [session]
      : (await context.runner.sessions()).filter(({ ticketId }) => ticketId === ticket.id)
    for (const each of sessions) {
      await context.runner.cleanup(each)
    }
  } catch (error) {
    console.error(`[dispatcher] cleanup of ${ticket.number} failed`, error)
  }
}
