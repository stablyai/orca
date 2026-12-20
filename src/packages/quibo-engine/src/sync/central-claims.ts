import { createClaimService } from '../claims'
import {
  CLAIM_LEASE_MS,
  EngineError,
  type Claim,
  type ClaimService,
  type Database,
  type EngineContext,
  type Queryable
} from '../contracts'
import { syncDatabases } from '.'
import { signedAuthor } from './signed-author'

// One clock for every lease: the machines' own clocks may disagree.
async function centralNow(db: Queryable): Promise<Date> {
  const [row] = await db.query<{ now: Date }>('SELECT clock_timestamp() AS now')
  return row.now
}

/**
 * Claims for a machine with a local database: only the central database grants them.
 * While it is unreachable `holds` is false and every other call throws `offline`.
 */
export function createCentralClaimService(
  context: Pick<EngineContext, 'db' | 'events' | 'clock'>,
  central: Database
): ClaimService {
  const events: EngineContext['events'] = {
    ...context.events,
    append: async (tx, event) =>
      context.events.append(tx, { ...event, author: await signedAuthor(tx, event.author) })
  }
  const claims = createClaimService({ ...context, db: central, events }, centralNow)

  const online = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call()
    } catch (error) {
      const reachable = await central.query('SELECT 1').then(
        () => true,
        () => false
      )
      if (error instanceof EngineError || reachable) {
        throw error
      }
      throw new EngineError('offline', 'The central database is unreachable')
    }
  }

  /** Central judges "run agents" and the claim's owner from its own machine row. */
  const publishMachine = async (machineId: string): Promise<void> => {
    const [machine] = await context.db.query(
      `SELECT id, owner_id, name, kind, run_agents, last_seen_at, version
       FROM machines WHERE id = $1`,
      [machineId]
    )
    if (!machine) {
      return
    }
    // Not run_agents: central may have turned it off. A local toggle arrives as an event.
    await central.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name,
         last_seen_at = excluded.last_seen_at, version = excluded.version`,
      Object.values(machine)
    )
  }

  /**
   * Keeps the claim number on the ticket and a copy of the claim, which the engine's own
   * ownership checks read. `since` predates the grant, so the copy never outlives the lease.
   */
  const remember = (claim: Claim, since: Date): Promise<void> =>
    context.db.transaction(async (tx) => {
      await tx.query(`SELECT set_config('quibo.applying', 'on', true)`)
      await tx.query('UPDATE tickets SET claim_number = $2 WHERE id = $1', [
        claim.ticketId,
        claim.claimNumber
      ])
      await tx.query(
        `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
         SELECT $1, $2, $3, $4, $5 WHERE EXISTS (SELECT 1 FROM machines WHERE id = $2)
         ON CONFLICT (ticket_id) DO UPDATE SET machine_id = excluded.machine_id,
           lease_id = excluded.lease_id, claim_number = excluded.claim_number,
           expires_at = excluded.expires_at`,
        [claim.ticketId, claim.machineId, claim.leaseId, claim.claimNumber, leaseEnd(since)]
      )
    })
  const leaseEnd = (since: Date): Date => new Date(since.getTime() + CLAIM_LEASE_MS)

  /** A claim taken back undid recovery's requeue centrally, which this copy may have pulled. */
  const matchRequeueUndone = async (ticketId: string): Promise<void> => {
    const [kept] = await central.query<{ status: string }>(
      'SELECT status FROM tickets WHERE id = $1',
      [ticketId]
    )
    if (kept?.status !== 'running') {
      return
    }
    await context.db.transaction(async (tx) => {
      await tx.query(`SELECT set_config('quibo.applying', 'on', true)`)
      await tx.query(
        `UPDATE tickets SET status = 'running', reason = ''
         WHERE id = $1 AND status IN ('open', 'waiting')`,
        [ticketId]
      )
    })
  }

  const extend = (
    how: 'heartbeat' | 'renew',
    ...[actor, ref]: Parameters<ClaimService['heartbeat']>
  ): Promise<Claim> =>
    online(async () => {
      const since = context.clock.now()
      const claim = await claims[how](actor, ref)
      // Also puts back a claim that a sync had dropped after recovery released it.
      await remember(claim, since)
      await matchRequeueUndone(claim.ticketId)
      return claim
    })

  return {
    claim: (actor, ticketId, machineId) =>
      online(async () => {
        // Central judges the ticket as this machine last left it.
        await syncDatabases(context.db, central)
        await publishMachine(machineId)
        const since = context.clock.now()
        const claim = await claims.claim(actor, ticketId, machineId)
        if (claim) {
          await remember(claim, since)
        }
        return claim
      }),
    heartbeat: (actor, ref) => extend('heartbeat', actor, ref),
    renew: (actor, ref) => extend('renew', actor, ref),
    release: (actor, ref, swept) =>
      online(async () => {
        // The ticket's final status must land while the claim still backs it.
        await syncDatabases(context.db, central)
        await claims.release(actor, ref, swept)
        await context.db.query('DELETE FROM claims WHERE ticket_id = $1 AND lease_id = $2', [
          ref.ticketId,
          ref.leaseId
        ])
      }),
    holds: async (actor, ref) => {
      try {
        return await online(() => claims.holds(actor, ref))
      } catch (error) {
        if (error instanceof EngineError && error.code === 'offline') {
          return false
        }
        throw error
      }
    },
    get: (actor, ticketId) => online(() => claims.get(actor, ticketId)),
    list: (actor, machineId) => online(() => claims.list(actor, machineId)),
    // Recovery runs at start: offline must mean "nothing to release", not a failed start.
    expired: async () => {
      try {
        return await online(() => claims.expired())
      } catch (error) {
        if (error instanceof EngineError && error.code === 'offline') {
          return []
        }
        throw error
      }
    }
  }
}
