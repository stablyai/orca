import { randomUUID } from 'node:crypto'
import {
  EngineError,
  type Actor,
  type Approval,
  type ApprovalService,
  type EngineContext,
  type Id,
  type Queryable
} from '../contracts'
import { forbid, requireMultiLine, requireRead, requireText, requireWrite } from '../tickets/access'

const FINISHED = ['stopping', 'done', 'cancelled']

type ApprovalRow = {
  id: string
  ticket_id: string
  step: string
  requested_at: Date
  decision: Approval['decision']
  decided_by: string | null
  approver: Approval['approver']
  claim_number: number | null
  note: string | null
  round: number | null
}

function toApproval(row: ApprovalRow): Approval {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    step: row.step,
    requestedAt: row.requested_at.toISOString(),
    decision: row.decision,
    decidedBy: row.decided_by,
    approver: row.approver,
    claimNumber: row.claim_number,
    note: row.note,
    round: row.round
  }
}

export const waitingReason = (step: string, approver: Approval['approver']): string =>
  approver === 'owner'
    ? `Waiting for the owner to approve ${step}`
    : `Waiting for approval of ${step}`

/** Why a ticket stopped or went back; without a note it says no more than that. */
export function rejectedReason(step: string, note: string | null): string {
  const line = note?.split('\n')[0].replaceAll('\t', ' ').slice(0, 200)
  return line ? `${step} was rejected: ${line}` : `${step} was rejected`
}

const MAX_NOTE = 8_000

function rejectionNote(decision: string, note: unknown): string | null {
  if (note === undefined || note === null || note === '') {
    return null
  }
  if (typeof note !== 'string' || note.length > MAX_NOTE) {
    throw new EngineError('invalid', `The note must be text of at most ${MAX_NOTE} characters`)
  }
  const text = note.replace(/\r\n?/g, '\n').trim()
  if (text && decision !== 'rejected') {
    throw new EngineError('invalid', 'Only a rejection takes a note')
  }
  requireMultiLine(text, 'note')
  return text || null
}

/** Locks the ticket, so approval changes and claims on it happen one at a time. */
async function lockTicket(tx: Queryable, ticketId: Id): Promise<string> {
  const [ticket] = await tx.query<{ status: string }>(
    'SELECT status FROM tickets WHERE id = $1 FOR UPDATE',
    [ticketId]
  )
  if (!ticket) {
    throw new EngineError('not-found', 'Ticket not found')
  }
  return ticket.status
}

async function requireOpenTicket(tx: Queryable, ticketId: Id): Promise<string> {
  const status = await lockTicket(tx, ticketId)
  if (FINISHED.includes(status)) {
    throw new EngineError('invalid', `The ticket is ${status}`)
  }
  return status
}

async function liveClaim(tx: Queryable, ticketId: Id, now: Date) {
  const [claim] = await tx.query<{ machine_id: string; claim_number: number }>(
    'SELECT machine_id, claim_number FROM claims WHERE ticket_id = $1 AND expires_at > $2',
    [ticketId, now]
  )
  return claim
}

async function isPersonStep(tx: Queryable, ticketId: Id, step: string): Promise<boolean> {
  const found = await tx.query(
    `SELECT 1 FROM tickets t JOIN workflows w ON w.name = t.workflow_name
     WHERE t.id = $1 AND w.steps @> $2::jsonb`,
    [ticketId, JSON.stringify([{ name: step, kind: 'person' }])]
  )
  return found.length > 0
}

/** The dispatcher sends the ticket back itself, under its claim. */
async function goesBack(tx: Queryable, ticketId: Id, step: string): Promise<boolean> {
  const found = await tx.query(
    `SELECT 1 FROM tickets t JOIN workflows w ON w.name = t.workflow_name,
       jsonb_array_elements(w.steps) s
     WHERE t.id = $1 AND s->>'name' = $2 AND s->>'kind' = 'person' AND s ? 'returnsTo'`,
    [ticketId, step]
  )
  return found.length > 0
}

async function setStatus(
  tx: Queryable,
  ticketId: Id,
  status: string,
  reason: string | null,
  now: Date
): Promise<void> {
  await tx.query(
    `UPDATE tickets SET status = $2, reason = $3, version = version + 1, updated_at = $4
     WHERE id = $1`,
    [ticketId, status, reason, now]
  )
}

/**
 * Spends a one-time machine allowance. Whoever claims a ticket calls this once the claim
 * is won; true means this claim was the one the person allowed.
 */
export async function useMachineAllowance(
  context: EngineContext,
  actor: Actor,
  ticketId: Id,
  machineId: Id
): Promise<boolean> {
  if (actor.kind !== 'engine' && !(actor.kind === 'machine' && actor.machineId === machineId)) {
    forbid('Only the engine or the allowed machine can use an allowance')
  }
  return context.db.transaction(async (tx) => {
    const used = await tx.query(
      `UPDATE machine_allowances SET used_at = $3
       WHERE ticket_id = $1 AND machine_id = $2 AND used_at IS NULL RETURNING ticket_id`,
      [ticketId, machineId, context.clock.now()]
    )
    if (used.length === 0) {
      return false
    }
    await context.events.append(tx, {
      ticketId,
      author: actor,
      type: 'machine.allowance-used',
      data: { machineId }
    })
    return true
  })
}

export function createApprovalService(context: EngineContext): ApprovalService {
  return {
    async list(actor, ticketId) {
      const now = context.clock.now()
      if (ticketId) {
        await requireRead(context.db, actor, ticketId, now)
      }
      const rows = await context.db.query<ApprovalRow>(
        `SELECT * FROM approvals a
         WHERE ($1::text IS NULL OR a.ticket_id = $1)
           AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM claims c
             WHERE c.ticket_id = a.ticket_id AND c.machine_id = $2 AND c.expires_at > $3))
         ORDER BY a.requested_at, a.id`,
        [ticketId ?? null, actor.role === 'cloud-runner' ? (actor.machineId ?? '') : null, now]
      )
      return rows.map(toApproval)
    },

    async request(actor, ticketId, step, approver = null, round) {
      requireText(step, 'step')
      const asking = actor.kind === 'engine' ? (round ?? null) : null
      return context.db.transaction(async (tx) => {
        const now = context.clock.now()
        await requireWrite(tx, actor, ticketId, now)
        await requireOpenTicket(tx, ticketId)
        const claim = await liveClaim(tx, ticketId, now)
        if (!claim) {
          throw new EngineError('claim-lost', 'Only a claimed ticket can wait for approval')
        }
        if (
          (actor.kind === 'agent' || actor.kind === 'machine') &&
          actor.machineId !== claim.machine_id
        ) {
          forbid('Another machine holds this ticket')
        }
        // Asked early by someone else, it could be approved before the run gets there.
        if (actor.kind !== 'engine' && (await isPersonStep(tx, ticketId, step))) {
          forbid(`Only the engine asks for ${step}, once the ticket gets there`)
        }
        const [pending] = await tx.query<ApprovalRow>(
          `SELECT * FROM approvals WHERE ticket_id = $1 AND step = $2 AND decision = 'pending'`,
          [ticketId, step]
        )
        if (pending) {
          // This run asks now, so a restart must not take the request for an earlier run's.
          const [taken] = await tx.query<ApprovalRow>(
            `UPDATE approvals SET approver = coalesce(approver, $2), claim_number = $3,
               round = coalesce($4, round)
             WHERE id = $1 RETURNING *`,
            [pending.id, approver, claim.claim_number, asking]
          )
          return toApproval(taken)
        }
        const [row] = await tx.query<ApprovalRow>(
          `INSERT INTO approvals (id, ticket_id, step, requested_at, approver, claim_number, round)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [randomUUID(), ticketId, step, now, approver, claim.claim_number, asking]
        )
        await setStatus(tx, ticketId, 'needs-approval', waitingReason(step, approver), now)
        await context.events.append(tx, {
          ticketId,
          author: actor,
          type: 'approval.requested',
          data: { approvalId: row.id, step, ...(approver ? { approver } : {}) }
        })
        return toApproval(row)
      })
    },

    async decide(actor, approvalId, decision, input) {
      if (actor.kind !== 'person' || !['owner', 'admin', 'member'].includes(actor.role)) {
        forbid('Only a person can approve or reject')
      }
      if (decision !== 'approved' && decision !== 'rejected') {
        throw new EngineError('invalid', 'The decision is approved or rejected')
      }
      const note = rejectionNote(decision, input)
      return context.db.transaction(async (tx) => {
        const now = context.clock.now()
        const [found] = await tx.query<{ ticket_id: string }>(
          'SELECT ticket_id FROM approvals WHERE id = $1',
          [approvalId]
        )
        if (!found) {
          throw new EngineError('not-found', 'Approval not found')
        }
        const ticketId = found.ticket_id
        const status = await requireOpenTicket(tx, ticketId)
        // Read under the ticket's lock, which a request changing the rule also takes.
        const [rule] = await tx.query<Pick<ApprovalRow, 'step' | 'approver'>>(
          'SELECT step, approver FROM approvals WHERE id = $1',
          [approvalId]
        )
        if (rule.approver === 'owner' && actor.role !== 'owner') {
          forbid(`Only the owner can approve or reject ${rule.step}`)
        }
        const [row] = await tx.query<ApprovalRow>(
          `UPDATE approvals
           SET decision = $2, decided_by = $3, decided_at = $4, decided_by_kind = $5, note = $6
           WHERE id = $1 AND decision = 'pending' RETURNING *`,
          [approvalId, decision, actor.memberId, now, actor.kind, note]
        )
        if (!row) {
          throw new EngineError('invalid', 'This approval was already decided')
        }
        const others = await tx.query(
          `SELECT 1 FROM approvals WHERE ticket_id = $1 AND decision = 'pending'`,
          [ticketId]
        )
        if (decision === 'rejected') {
          const back = status === 'needs-approval' && (await goesBack(tx, ticketId, row.step))
          const next = back ? 'needs-approval' : 'needs-owner'
          await setStatus(tx, ticketId, next, rejectedReason(row.step, note), now)
        } else if (status === 'needs-approval' && others.length === 0) {
          if (row.approver === 'owner') {
            // Not open: that starts the workflow over, and this approval would be asked again.
            await setStatus(tx, ticketId, 'needs-approval', `${row.step} was approved`, now)
          } else {
            const running = await liveClaim(tx, ticketId, now)
            await setStatus(tx, ticketId, running ? 'running' : 'open', null, now)
          }
        }
        await context.events.append(tx, {
          ticketId,
          author: actor,
          type: 'approval.decided',
          data: { approvalId, step: row.step, decision, ...(note ? { note } : {}) }
        })
        return toApproval(row)
      })
    },

    async allowMachineOnce(actor, ticketId, machineId) {
      // Choosing where code and secrets go is a runner rule, so it takes the same people.
      if (actor.kind !== 'person' || (actor.role !== 'owner' && actor.role !== 'admin')) {
        forbid('Only an owner or admin can allow another machine')
      }
      await context.db.transaction(async (tx) => {
        const now = context.clock.now()
        const status = await requireOpenTicket(tx, ticketId)
        const machines = await tx.query('SELECT 1 FROM machines WHERE id = $1', [machineId])
        if (machines.length === 0) {
          throw new EngineError('not-found', 'Machine not found')
        }
        await tx.query(
          `INSERT INTO machine_allowances (ticket_id, machine_id, allowed_by, allowed_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (ticket_id) DO UPDATE SET machine_id = excluded.machine_id,
             allowed_by = excluded.allowed_by, allowed_at = excluded.allowed_at, used_at = NULL`,
          [ticketId, machineId, actor.memberId, now]
        )
        if (status === 'needs-owner') {
          await setStatus(tx, ticketId, 'open', null, now)
        }
        await context.events.append(tx, {
          ticketId,
          author: actor,
          type: 'machine.allowed',
          data: { machineId }
        })
      })
    }
  }
}
