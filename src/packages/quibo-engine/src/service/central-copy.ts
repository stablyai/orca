import type { Database, EngineConfig, EngineContext, Id } from '../contracts'
import { createDatabase } from '../db'
import { linkLocalDatabase, syncDatabases } from '../sync'
import { createEventStore, createMemberService } from '../tickets'
import { ensureOwner } from './host-machine'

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
  context.db = createDatabase(context)
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  const linked = (await local.query('SELECT 1 FROM sync_state')).length > 0
  try {
    if (!linked) {
      // An existing central database is never upgraded from here.
      if ((await context.db.schemaVersion()) === 0) {
        await context.db.migrate()
      }
      await ensureOwner(context)
      await linkLocalDatabase(local, context.db)
    }
    await syncDatabases(local, context.db)
    const [row] = await context.db.query<{ id: Id | null }>('SELECT quibo_current_member() AS id')
    return row?.id ?? null
  } catch (error) {
    const reachable = await context.db.query('SELECT 1').then(
      () => true,
      () => false
    )
    // A linked machine starts offline on what it already has.
    if (!linked || reachable) {
      throw error
    }
    return null
  } finally {
    await context.db.close()
  }
}
