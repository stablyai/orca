import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { integer } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { RelayDatabase } from '../../database/database.js'

const REGION_PREFERENCE_RETENTION_MS = 30 * 24 * 60 * 60_000

export async function recordRegionPreference(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  preferredRegion: RelayRegion | undefined,
  observedAt: number
): Promise<void> {
  if (!preferredRegion) {
    return
  }
  await database.query(
    `INSERT INTO relay_assignment_region_preferences
       (user_id, relay_host_id, preferred_region, observed_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, relay_host_id) DO UPDATE SET
         preferred_region = CASE
           WHEN excluded.observed_at >= relay_assignment_region_preferences.observed_at
             THEN excluded.preferred_region
           ELSE relay_assignment_region_preferences.preferred_region
         END,
         observed_at = CASE
           WHEN excluded.observed_at >= relay_assignment_region_preferences.observed_at
             THEN excluded.observed_at
           ELSE relay_assignment_region_preferences.observed_at
         END`,
    [identity.userId, identity.relayHostId, preferredRegion, observedAt]
  )
}

export async function releaseExpiredRegionPreferences(
  context: AssignmentStoreContext
): Promise<number> {
  const result = await context.database.query(
    `DELETE FROM relay_assignment_region_preferences WHERE observed_at < ?`,
    [context.now() - REGION_PREFERENCE_RETENTION_MS]
  )
  return integer(result[0]!, 'changes')
}
