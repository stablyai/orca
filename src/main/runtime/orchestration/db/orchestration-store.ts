import type Database from '../../../sqlite/sync-database'
import type { OrchestrationDb } from './orchestration-db'

export abstract class OrchestrationStore {
  constructor(protected readonly orchestration: OrchestrationDb) {}

  /** Read on each use: opening replaces the connection when it sets an unreadable file aside. */
  protected get db(): Database.Database {
    return this.orchestration.db
  }
}
