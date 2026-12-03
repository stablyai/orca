import type Database from '../../../sqlite/sync-database'
import type { OrchestrationDb } from './orchestration-db'

const owners = new WeakMap<Database.Database, OrchestrationDb>()

export function adoptOrchestrationConnection(owner: OrchestrationDb): void {
  owners.set(owner.db, owner)
}

/** The OrchestrationDb a connection belongs to, for lifecycle hooks that are handed only the connection. */
export function orchestrationDbOfConnection(db: Database.Database): OrchestrationDb | undefined {
  return owners.get(db)
}
