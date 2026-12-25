import type Database from '../../../sqlite/sync-database'
import { notifyCrewAfter } from '../crew/crew-mutation-notifications'
import type { CrewMutation } from '../crew/crew-mutation-scopes'
import type { OrchestrationDb } from './orchestration-db'

export abstract class OrchestrationStore {
  constructor(protected readonly orchestration: OrchestrationDb) {}

  /** Read on each use: opening replaces the connection when it sets an unreadable file aside. */
  protected get db(): Database.Database {
    return this.orchestration.db
  }

  /** Runs one of the mutations a crew shows, then tells the crews it can change. */
  protected notifyCrewAfter<T>(name: CrewMutation, input: unknown, mutate: () => T): T {
    return notifyCrewAfter(this.orchestration, name, input, mutate)
  }
}
