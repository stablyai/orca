import type {
  Actor,
  Approval,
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

export type ResumePoint = {
  startAt: number
  adopted: RunSession | null
  /** The first step's approval was asked before this claim, by the run this one continues. */
  resuming: boolean
  /** Why the run cannot go on: its workflow no longer has the person step it waits at. */
  lostGate?: string
}

/** Where a run picks up, with the agent already working there; null when that agent is gone. */
export async function resumePoint(
  context: EngineContext,
  run: ClaimedRun,
  requestFor: (ticket: Ticket, step: WorkflowStep) => RunRequest
): Promise<ResumePoint | null> {
  if (run.readopt) {
    // The latest step with an agent is where the earlier run stopped.
    for (let index = run.steps.length - 1; index >= 0; index--) {
      const adopted = await context.runner.adopt?.(requestFor(run.ticket, run.steps[index]))
      if (adopted) {
        return { startAt: index, adopted, resuming: false }
      }
    }
    return null
  }
  // A ticket left waiting for approval picks up at that step, not from the start.
  if (run.ticket.status !== 'needs-approval') {
    return { startAt: 0, adopted: null, resuming: false }
  }
  const asked = await context.approvals.list(run.actor, run.ticket.id)
  const isPersonal =
    run.steps.some((step) => step.kind === 'person') || asked.some(({ approver }) => approver)
  if (isPersonal) {
    return personResumePoint(context, run, asked)
  }
  const names = new Set(asked.map((approval) => approval.step))
  const index = run.steps
    .map((step) => step.needsApproval && names.has(step.name))
    .lastIndexOf(true)
  return { startAt: Math.max(index, 0), adopted: null, resuming: true }
}

async function personResumePoint(
  context: EngineContext,
  { actor, ticket, steps }: ClaimedRun,
  asked: Approval[]
): Promise<ResumePoint> {
  const fresh = { startAt: 0, adopted: null, resuming: false }
  // Someone else moving the ticket to needs-approval must not bring an earlier run's approval back.
  let pausedBy: Actor['kind'] | undefined
  for (const { type, author, data } of await context.tickets.history(actor, ticket.id)) {
    const engineAsked = type === 'approval.requested' && author.kind === 'engine'
    if (engineAsked || setsNeedsApproval(type, data)) {
      pausedBy = author.kind
    }
  }
  if (pausedBy !== 'engine') {
    return fresh
  }
  // Within one claim steps only go forward, so its last asked step is where the run waited.
  const claims = asked.map(({ claimNumber }) => claimNumber ?? 0)
  const current = asked.filter(({ claimNumber }) => (claimNumber ?? 0) === Math.max(...claims))
  const lost = current.find(
    ({ approver, step }) =>
      approver && !steps.some(({ name, kind }) => name === step && kind === 'person')
  )
  if (lost) {
    const lostGate = `The ticket waits for the owner at ${lost.step}, but its workflow no longer has that step`
    return { ...fresh, lostGate }
  }
  const names = new Set(current.map(({ step }) => step))
  const index = steps.map((step) => step.needsApproval && names.has(step.name)).lastIndexOf(true)
  return index === -1 ? fresh : { startAt: index, adopted: null, resuming: true }
}

const setsNeedsApproval = (type: string, { changes }: Record<string, unknown>): boolean =>
  type === 'ticket.updated' &&
  typeof changes === 'object' &&
  changes !== null &&
  'status' in changes &&
  changes.status === 'needs-approval'
