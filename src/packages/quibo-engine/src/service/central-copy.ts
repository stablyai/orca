import {
  EngineError,
  type Database,
  type EngineConfig,
  type EngineContext,
  type Id
} from '../contracts'
import { createDatabase } from '../db'
import { nameFailedDatabase } from '../db/name-failed-database'
import { linkLocalDatabase, syncDatabases } from '../sync'
import { createEventStore, createMemberService } from '../tickets'
import { ensureOwner } from './host-machine'

/** Creates an empty schema, and upgrades one only as its database owner: never a member login. */
async function upgradeCentral(central: Database): Promise<void> {
  const [table] = await central.query<{ owned: boolean }>(
    `SELECT pg_has_role(relowner, 'USAGE') AS owned FROM pg_class
     WHERE oid = to_regclass('schema_migrations')`
  )
  if (table?.owned ?? true) {
    await central.migrate()
  }
}

/**
 * With a central DSN, makes the engine's own database a synced copy of the central one.
 * Members can only be created centrally, so this runs before the host machine is set up.
 * Returns the member this computer's central login belongs to, if it is a member login.
 */
export async function prepareCentralCopy(
  local: Database,
  config: EngineConfig,
  centralDsn: string
): Promise<Id | null> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the database and members read only what is set here
  const context = {
    config: { ...config, dsn: centralDsn },
    clock: { now: () => new Date() }
  } as EngineContext
  context.db = createDatabase(context, 'central')
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  const linked = (await local.query('SELECT 1 FROM sync_state')).length > 0
  const currentMember = async (): Promise<Id | null> => {
    const [row] = await context.db.query<{ id: Id | null }>('SELECT quibo_current_member() AS id')
    return row?.id ?? null
  }
  try {
    await upgradeCentral(context.db)
    if (!linked) {
      // A member login may not see the owner (cloud runners cannot), and never creates one.
      if (!(await currentMember())) {
        await ensureOwner(context)
      }
      await linkLocalDatabase(local, context.db)
    }
    await syncDatabases(local, context.db)
    return await currentMember()
  } catch (error) {
    const failure: unknown = await context.db.query('SELECT 1').then(
      () => null,
      (probe: unknown) => probe
    )
    const reachable = failure === null
    // A linked machine starts offline on what it already has.
    if (!linked || reachable) {
      // Linking and syncing touch both databases, so only an unreachable central is certain.
      throw reachable ? error : nameFailedDatabase(error, 'central')
    }
    if (failure instanceof EngineError) {
      console.error(`[sync] starting on the local copy. ${failure.message}`)
    }
    return null
  } finally {
    await context.db.close()
  }
}
