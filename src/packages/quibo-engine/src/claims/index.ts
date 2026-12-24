import { randomUUID } from 'node:crypto'
import {
  CLAIM_LEASE_MS,
  EngineError,
  type Actor,
  type Claim,
  type ClaimRef,
  type ClaimService,
  type EngineContext,
  type Id,
  type Machine,
  type Queryable
} from '../contracts'
import { cloudBudgetRefusal } from '../budget'
import { runnerRuleRefusal } from '../workflows/ticket-runner-rule'
import { refuseHeldElsewhere } from '../tickets/held-elsewhere'

type ClaimRow = {
  ticket_id: string
  machine_id: string
  lease_id: string
  claim_number: number
  expires_at: Date
}

const COLUMNS = 'ticket_id, machine_id, lease_id, claim_number, expires_at'

function toClaim(row: ClaimRow): Claim {
  return {
    ticketId: row.ticket_id,
    machineId: row.machine_id,
    leaseId: row.lease_id,
    claimNumber: row.claim_number,
    expiresAt: row.expires_at.toISOString()
  }
}

/** Machines and their agents act only for their own machine; people and the engine for any. */
function mayActFor(actor: Actor, machineId: Id): boolean {
  const anyMachine = actor.kind === 'person' || actor.kind === 'engine'
  return actor.role !== 'viewer' && (anyMachine || actor.machineId === machineId)
}

export function createClaimService(
  context: Pick<EngineContext, 'db' | 'events' | 'clock'>,
  readNow: (db: Queryable) => Promise<Date> = async () => context.clock.now()
): ClaimService {
  const leaseEnd = (from: Date): Date => new Date(from.getTime() + CLAIM_LEASE_MS)

  /** The row behind `ref` if the actor may use it, expired or not. */
  const find = async (db: Queryable, actor: Actor, ref: ClaimRef): Promise<ClaimRow | null> => {
    const [row] = await db.query<ClaimRow>(
      `SELECT ${COLUMNS} FROM claims
       WHERE ticket_id = $1 AND lease_id = $2 AND claim_number = $3 FOR UPDATE`,
      [ref.ticketId, ref.leaseId, ref.claimNumber]
    )
    return row && mayActFor(actor, row.machine_id) ? row : null
  }
  // Callers lock the row first, so the time is read after any wait for it.
  const isLive = async (db: Queryable, row: ClaimRow): Promise<boolean> =>
    row.expires_at > (await readNow(db))
  const lost = (ref: ClaimRef): EngineError =>
    new EngineError('claim-lost', `Claim ${ref.claimNumber} on ${ref.ticketId} is no longer held`)

  /** Asked after the claim is written: from then on a removal waits for this transaction. */
  const isRemoved = async (tx: Queryable, machineId: Id): Promise<boolean> => {
    const rows = await tx.query('SELECT 1 FROM machines WHERE id = $1 AND removed_at IS NULL', [
      machineId
    ])
    return rows.length === 0
  }

  const extend = (actor: Actor, ref: ClaimRef): Promise<Claim> =>
    context.db.transaction(async (tx) => {
      const held = await find(tx, actor, ref)
      if (!held || !(await isLive(tx, held))) {
        throw lost(ref)
      }
      const [row] = await tx.query<ClaimRow>(
        `UPDATE claims SET expires_at = $2 WHERE ticket_id = $1 RETURNING ${COLUMNS}`,
        [ref.ticketId, leaseEnd(await readNow(tx))]
      )
      return toClaim(row)
    })

  /** Takes back a lapsed claim, or one a sweep released, if nobody claimed the ticket since. */
  const takeBack = (actor: Actor, ref: ClaimRef): Promise<Claim> =>
    context.db.transaction(async (tx) => {
      // The function locks ticket before claim, as claim() does, so nothing is locked here first.
      const [{ version }] = await tx.query<{ version: number | null }>(
        'SELECT quibo_renew_lapsed_claim($1, $2, $3, $4) AS version',
        [ref.ticketId, ref.leaseId, ref.claimNumber, leaseEnd(await readNow(tx))]
      )
      const held = version === null ? null : await find(tx, actor, ref)
      if (version === null || !held || (await isRemoved(tx, held.machine_id))) {
        throw lost(ref)
      }
      // Rolls back the renewal: a finished ticket must not carry a live claim again.
      const [ticket] = await tx.query<{ status: string }>(
        'SELECT status FROM tickets WHERE id = $1',
        [ref.ticketId]
      )
      if (['done', 'cancelled'].includes(ticket.status)) {
        throw lost(ref)
      }
      if (version > 0) {
        await context.events.append(tx, {
          ticketId: ref.ticketId,
          author: actor,
          type: 'ticket.updated',
          data: { version, changes: { status: 'running', reason: '' } }
        })
      }
      return toClaim(held)
    })

  return {
    claim: (actor, ticketId, machineId) => {
      if (!mayActFor(actor, machineId)) {
        throw new EngineError('forbidden', 'This actor cannot claim for that machine')
      }
      return context.db.transaction(async (tx) => {
        // The ticket row serialises claimers, including while no claim row exists.
        const [ticket] = await tx.query<{
          status: string
          workflow_name: string | null
          awaiting_launch: boolean
        }>('SELECT status, workflow_name, awaiting_launch FROM tickets WHERE id = $1 FOR UPDATE', [
          ticketId
        ])
        if (!ticket) {
          throw new EngineError('not-found', `No ticket ${ticketId}`)
        }
        await refuseHeldElsewhere(tx, ticketId)
        if (['stopping', 'done', 'cancelled'].includes(ticket.status)) {
          throw new EngineError('invalid', `A ${ticket.status} ticket cannot be claimed`)
        }
        if (ticket.awaiting_launch) {
          throw new EngineError('invalid', 'This ticket is waiting for Launch')
        }
        const disabled = await tx.query('SELECT 1 FROM workflows WHERE name = $1 AND disabled', [
          ticket.workflow_name
        ])
        if (disabled.length > 0) {
          throw new EngineError('invalid', `Workflow ${ticket.workflow_name} is disabled`)
        }
        const [machine] = await tx.query<{
          owner_id: Id
          run_agents: boolean
          kind: Machine['kind']
        }>('SELECT owner_id, run_agents, kind FROM machines WHERE id = $1 AND removed_at IS NULL', [
          machineId
        ])
        if (!machine) {
          throw new EngineError('not-found', `No machine ${machineId}`)
        }
        // The database says the same: a member claims only as a machine of their own.
        if (actor.role === 'member' && actor.memberId && machine.owner_id !== actor.memberId) {
          throw new EngineError('forbidden', 'This actor cannot claim for that machine')
        }
        if (!machine.run_agents) {
          throw new EngineError('forbidden', '"Run agents" is off on that machine')
        }
        const refusal =
          (await runnerRuleRefusal(tx, ticketId, { id: machineId, kind: machine.kind })) ??
          (await cloudBudgetRefusal(tx, ticketId, machineId))
        if (refusal) {
          throw new EngineError('forbidden', refusal)
        }
        // Locking the claim row makes an in-flight heartbeat visible before judging expiry.
        const [current] = await tx.query<ClaimRow>(
          `SELECT ${COLUMNS} FROM claims WHERE ticket_id = $1 FOR UPDATE`,
          [ticketId]
        )
        // Refused for the holder too: a second start must not fence its own running agent.
        if (current && (await isLive(tx, current))) {
          return null
        }
        const [{ claim_number }] = await tx.query<{ claim_number: number }>(
          'UPDATE tickets SET claim_number = claim_number + 1 WHERE id = $1 RETURNING claim_number',
          [ticketId]
        )
        const [row] = await tx.query<ClaimRow>(
          `INSERT INTO claims (${COLUMNS}) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (ticket_id) DO UPDATE SET machine_id = excluded.machine_id,
             lease_id = excluded.lease_id, claim_number = excluded.claim_number,
             expires_at = excluded.expires_at
           RETURNING ${COLUMNS}`,
          [ticketId, machineId, randomUUID(), claim_number, leaseEnd(await readNow(tx))]
        )
        if (await isRemoved(tx, machineId)) {
          throw new EngineError('not-found', `No machine ${machineId}`)
        }
        await context.events.append(tx, {
          ticketId,
          author: actor,
          type: 'claim.claimed',
          data: { machineId, claimNumber: claim_number }
        })
        return toClaim(row)
      })
    },

    heartbeat: (actor, ref) => extend(actor, ref),
    renew: (actor, ref) =>
      extend(actor, ref).catch((error: unknown) => {
        if (error instanceof EngineError && error.code === 'claim-lost') {
          return takeBack(actor, ref)
        }
        throw error
      }),

    release: (actor, ref, swept) =>
      context.db.transaction(async (tx) => {
        // Ticket before claim, as claim() locks them: the event's foreign key needs the ticket.
        await tx.query('SELECT 1 FROM tickets WHERE id = $1 FOR KEY SHARE', [ref.ticketId])
        const held = await find(tx, actor, ref)
        // Recovery, as the engine, clears expired claims.
        const live = held !== null && (await isLive(tx, held))
        if (!held || !(actor.kind === 'engine' || live)) {
          throw lost(ref)
        }
        // Recorded first: a runner may write on a ticket only under its claim.
        await context.events.append(tx, {
          ticketId: ref.ticketId,
          author: actor,
          type: 'claim.released',
          // A lapsed lease was swept, not let go: its run may still take it back.
          data: {
            machineId: held.machine_id,
            claimNumber: held.claim_number,
            leaseId: held.lease_id,
            lapsed: swept || !live
          }
        })
        await tx.query('DELETE FROM claims WHERE ticket_id = $1', [ref.ticketId])
      }),

    holds: async (actor, ref) => {
      const row = await find(context.db, actor, ref)
      return row !== null && (await isLive(context.db, row))
    },

    get: async (_actor, ticketId) => {
      const [row] = await context.db.query<ClaimRow>(
        `SELECT ${COLUMNS} FROM claims WHERE ticket_id = $1 AND expires_at > $2`,
        [ticketId, await readNow(context.db)]
      )
      return row ? toClaim(row) : null
    },

    list: async (_actor, machineId) => {
      const rows = await context.db.query<ClaimRow>(
        `SELECT ${COLUMNS} FROM claims
         WHERE expires_at > $1 AND ($2::text IS NULL OR machine_id = $2)
         ORDER BY ticket_id`,
        [await readNow(context.db), machineId ?? null]
      )
      return rows.map(toClaim)
    },

    expired: async () => {
      const rows = await context.db.query<ClaimRow>(
        `SELECT ${COLUMNS} FROM claims WHERE expires_at <= $1 ORDER BY expires_at`,
        [await readNow(context.db)]
      )
      return rows.map(toClaim)
    }
  }
}
