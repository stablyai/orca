import type { Actor, EngineContext, RunRequest, RunSession, Ticket } from '../contracts'
import { recordLeftUsage } from '../recovery/left-usage'

/** Settles this ticket's waits that no run follows, so their cost is counted and their agent may be closed. */
export async function settleLeftWaits(
  context: EngineContext,
  actor: Actor,
  ticket: Ticket
): Promise<RunSession[]> {
  const left = (await context.runner.sessions()).filter(
    (session) => session.waiting && session.ticketId === ticket.id
  )
  for (const session of left) {
    await context.runner.endWait?.(session)
  }
  await recordLeftUsage(context, actor, ticket, left)
  return left
}

/** Starts a step's agent. One that an earlier run left waiting is settled first: this run replaces it. */
export async function startAgent(
  context: EngineContext,
  actor: Actor,
  request: RunRequest
): Promise<RunSession> {
  await settleLeftWaits(context, actor, request.ticket)
  return context.runner.start(request)
}
