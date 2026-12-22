import type {
  Actor,
  Claim,
  EngineContext,
  Id,
  Project,
  RunRequest,
  RunSession,
  Ticket,
  WorkflowStep
} from '../contracts'
import type { ClaimedRun } from './claimed-run'

export const SINGLE_STEP: WorkflowStep[] = [{ name: 'run', needsApproval: false }]

type LapsedRun = { ticket: Ticket; claim: Claim; project: Project; steps: WorkflowStep[] }

/** Takes this machine's lapsed claim back, or null when there is nothing to follow. */
export async function takeBackRun(
  context: EngineContext,
  actor: Actor,
  { id, projectId, workflowName, status }: Ticket,
  machineId: Id
): Promise<LapsedRun | null> {
  const waits = status === 'needs-owner'
  const claim =
    (await context.claims.expired()).find(
      (lapsed) => lapsed.ticketId === id && lapsed.machineId === machineId
    ) ?? (waits ? await sweptClaim(context, id, machineId) : null)
  const project = (await context.members.projects(actor)).find((p) => p.id === projectId)
  if (!claim || !project) {
    return null
  }
  const steps = workflowName
    ? (await context.workflows.get(actor, workflowName)).steps
    : SINGLE_STEP
  await context.claims.renew(actor, claim)
  const ticket = await context.tickets.get(actor, id)
  if (ticket.status === 'running' || (waits && ticket.status === 'needs-owner')) {
    return { ticket, claim, project, steps }
  }
  if (waits) {
    // A person moved it just now, and must not have to wait for this lease to lapse again.
    await context.claims.release(actor, claim)
  }
  return null
}

/** The ticket's latest claim, if another engine released it here only for having lapsed. */
async function sweptClaim(
  context: EngineContext,
  ticketId: Id,
  machineId: Id
): Promise<Claim | null> {
  const [swept] = await context.db.query<{ lease_id: string; claim_number: number; at: Date }>(
    `SELECT e.data->>'leaseId' AS lease_id, t.claim_number, e.created_at AS at
     FROM tickets t JOIN events e ON e.ticket_id = t.id
     WHERE t.id = $1 AND e.type = 'claim.released' AND e.data->>'machineId' = $2
       AND e.data->>'claimNumber' = t.claim_number::text AND e.data->>'lapsed' = 'true'
     ORDER BY e.sequence DESC LIMIT 1`,
    [ticketId, machineId]
  )
  return swept
    ? {
        ticketId,
        machineId,
        leaseId: swept.lease_id,
        claimNumber: swept.claim_number,
        expiresAt: swept.at.toISOString()
      }
    : null
}

/** Where a run picks up, with the agent already working there; null when that agent is gone. */
export async function resumePoint(
  context: EngineContext,
  run: ClaimedRun,
  requestFor: (ticket: Ticket, step: WorkflowStep) => RunRequest
): Promise<{ startAt: number; adopted: RunSession | null } | null> {
  if (run.readopt) {
    // The latest step with an agent is where the earlier run stopped.
    for (let index = run.steps.length - 1; index >= 0; index--) {
      const adopted = await context.runner.adopt?.(requestFor(run.ticket, run.steps[index]))
      if (adopted) {
        return { startAt: index, adopted }
      }
    }
    return null
  }
  // A ticket left waiting for approval picks up at that step, not from the start.
  if (run.ticket.status !== 'needs-approval') {
    return { startAt: 0, adopted: null }
  }
  const asked = await context.approvals.list(run.actor, run.ticket.id)
  const names = new Set(asked.map((approval) => approval.step))
  const index = run.steps
    .map((step) => step.needsApproval && names.has(step.name))
    .lastIndexOf(true)
  return { startAt: Math.max(index, 0), adopted: null }
}
