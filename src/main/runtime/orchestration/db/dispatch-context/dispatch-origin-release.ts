import type { OrchestrationDb } from '../orchestration-db'

/** Clears the recorded origin of the Dispatches started for it that `releases` picks. */
export function releaseDispatchOrigins(
  db: OrchestrationDb,
  originRef: string,
  releases: (dispatchId: string) => boolean
): void {
  const rows = db.db.prepare('SELECT id FROM dispatch_contexts WHERE origin_ref = ?').all(originRef)
  // Every row is judged before any changes.
  const ids = rows.flatMap(({ id }) => (typeof id === 'string' && releases(id) ? [id] : []))
  const release = db.db.prepare('UPDATE dispatch_contexts SET origin_ref = NULL WHERE id = ?')
  for (const id of ids) {
    release.run(id)
  }
}
