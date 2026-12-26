// The host's credential and assignment records, opened on first use so an object nobody pushed
// keeps no storage.
import { edgeBackend, type EdgeBackend } from '../edge-backend'
import { edgeConfig, type Env } from '../env'
import { ObjectStore } from '../object-store'

export class HostDatabase {
  private openStore: ObjectStore | null = null
  private openBackend: EdgeBackend | null = null
  private pushedCache: boolean | null = null

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env
  ) {}

  get backend(): EdgeBackend {
    this.openBackend ??= edgeBackend(
      this.env,
      edgeConfig(this.env).backend === 'object'
        ? { database: this.store.database, assignments: this.store }
        : undefined
    )
    return this.openBackend
  }

  // Phase 2: this host's credential tables and pushed assignment, in the object's own SQLite.
  get store(): ObjectStore {
    this.openStore ??= new ObjectStore(
      this.storage.sql,
      (operation) => this.storage.transaction(() => operation()),
      edgeConfig(this.env).cellId,
      (operation) => this.storage.transactionSync(operation)
    )
    return this.openStore
  }

  // Whether the object holds an assignment row. Read-only: an object nobody pushed has no tables,
  // and this must not create them.
  pushed(): boolean {
    if (this.pushedCache !== null) {
      return this.pushedCache
    }
    const sql = this.storage.sql
    if (
      sql
        .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'edge_assignment'")
        .toArray().length === 0
    ) {
      this.pushedCache = false
      return false
    }
    this.pushedCache = sql.exec('SELECT 1 FROM edge_assignment WHERE id = 1').toArray().length > 0
    return this.pushedCache
  }

  assignmentWritten(): void {
    this.pushedCache = null
  }

  forget(): void {
    this.openStore = null
    this.openBackend = null
    this.pushedCache = null
  }
}
