import type {
  Actor,
  EngineContext,
  Finding,
  Id,
  RunSession,
  Ticket,
  TicketEvent
} from '../contracts'

type Report = (history: TicketEvent[], finding: Finding) => Promise<Finding | null>

/** The runner removes only what it can prove is saved; what it keeps is flagged, not reopened. */
export async function freeWorktrees(
  context: EngineContext,
  actor: Actor,
  report: Report,
  done: Ticket[],
  sessions: Map<Id, { session: RunSession }[]> | null
): Promise<Finding[]> {
  const findings: Finding[] = []
  for (const listed of done) {
    const own = sessions?.get(listed.id)
    if (!own) {
      continue
    }
    try {
      const ticket = await context.tickets.get(actor, listed.id)
      // A held claim means the dispatcher is still finishing and cleans up itself.
      if (ticket.status !== 'done' || (await context.claims.get(actor, ticket.id))) {
        continue
      }
      for (const { session } of own) {
        const reason = await context.runner.cleanup(session)
        if (!reason) {
          continue
        }
        const path = session.workspacePath ?? session.id
        const finding = await report(await context.tickets.history(actor, ticket.id), {
          ticketId: ticket.id,
          kind: 'worktree-kept',
          action: 'unclear',
          key: `worktree-kept:${path}:${reason}`,
          detail: `the ticket is done but its worktree was kept at ${path}: ${reason}`,
          sessionId: session.id
        })
        if (finding) {
          findings.push(finding)
        }
      }
    } catch (error) {
      console.error(`Reconciler could not free the worktree of ticket ${listed.id}`, error)
    }
  }
  return findings
}
