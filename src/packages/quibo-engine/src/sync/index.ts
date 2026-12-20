import { EngineError, type Database } from '../contracts'
import { centralOrg, linkedOrg, refuseOtherOrg, requireSameSchema } from './link'
import { pull } from './pull'
import { push, type SyncConflict } from './push'

export { createCentralClaimService } from './central-claims'
export { linkLocalDatabase } from './link'
export type { SyncConflict } from './push'

export type SyncResult = { pushed: number; conflicts: SyncConflict[]; pulled: number }

/** Pushes the outbox, then pulls. Safe to repeat after any failure. */
export async function syncDatabases(local: Database, central: Database): Promise<SyncResult> {
  await requireSameSchema(local, central)
  const org = await linkedOrg(local)
  if (org === undefined) {
    throw new EngineError('invalid', 'Link the local database first')
  }
  if (org !== (await centralOrg(central))) {
    refuseOtherOrg()
  }
  const sent = await push(local, central)
  return { ...sent, pulled: await pull(local, central) }
}
