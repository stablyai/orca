import { createClaimService } from '../claims'
import {
  EngineError,
  type Claim,
  type ClaimService,
  type Database,
  type EngineContext,
  type Queryable
} from '../contracts'
import { syncDatabases } from '.'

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
  const claims = createClaimService({ ...context, db: central }, centralNow)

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

  /** So that this machine's next changes carry the number it was just given. */
  const remember = (claim: Claim): Promise<void> =>
    context.db.transaction(async (tx) => {
      await tx.query(`SELECT set_config('quibo.applying', 'on', true)`)
      await tx.query('UPDATE tickets SET claim_number = $2 WHERE id = $1', [
        claim.ticketId,
        claim.claimNumber
      ])
    })

  return {
    claim: (actor, ticketId, machineId) =>
      online(async () => {
        // Central judges the ticket as this machine last left it.
        await syncDatabases(context.db, central)
        const claim = await claims.claim(actor, ticketId, machineId)
        if (claim) {
          await remember(claim)
        }
        return claim
      }),
    heartbeat: (actor, ref) => online(() => claims.heartbeat(actor, ref)),
    release: (actor, ref) => online(() => claims.release(actor, ref)),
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
    expired: () => online(() => claims.expired())
  }
}
