import { existsSync } from 'node:fs'
import type { OrchestrationDb } from './orchestration-db'
import { constructOrchestrationDb, orchestrationDbClassLoaded } from './orchestration-db-class'
import { hasOrchestrationState } from './orchestration-state-probe'
import {
  OrchestrationDbMaintenance,
  reclaimOrchestrationFreePagesAtQuit
} from './maintenance/orchestration-db-maintenance'
import {
  checkpointOffMainThread,
  type OrchestrationCheckpointThread
} from './maintenance/orchestration-checkpoint-thread'
import { isReleasedChatReadable } from './maintenance/released-chat-readable'
import { closeOrchestrationReader } from './reader-worker/orchestration-reader-client'
import type { IncrementalConversion } from './maintenance/orchestration-db-incremental-conversion'
import {
  cancelOrchestrationSchemaPreparation,
  prepareOrchestrationSchemaOffMain
} from './schema-prep/orchestration-schema-prep-client'
import type { OrchestrationSchemaFingerprint } from './schema/prepare-orchestration-schema'

type MaintenanceArguments = ConstructorParameters<typeof OrchestrationDbMaintenance>

type OrchestrationDatabaseHost = {
  path(): string
  liveness: MaintenanceArguments[2]
  getItemDispatchHolds: NonNullable<MaintenanceArguments[5]>
  /** Starts what reads the database, once its maintenance runs. */
  startServices(db: OrchestrationDb): void
  /** Quit has begun: nothing may be delivered from the database any more. */
  stopDelivery(): void
  /** The file is about to be converted: drops every timer still holding the database. */
  releaseForConversion(): void
}

/** This host's orchestration database: opened on first use, maintained while open, compacted at quit. */
export class OrchestrationDatabase {
  current: OrchestrationDb | null = null
  private maintenance: OrchestrationDbMaintenance | undefined
  private checkpoints: OrchestrationCheckpointThread | undefined
  private startedServices = false
  private conversionAllowed = false
  private closed = false
  private startupPreparation: Promise<void> | undefined
  private preparedSchema: OrchestrationSchemaFingerprint | undefined

  constructor(private readonly host: OrchestrationDatabaseHost) {}

  /** Starts preparing an existing database's persistent schema off main, single-flight per path. */
  prepareForStartup(): Promise<void> {
    if (this.startupPreparation) {
      return this.startupPreparation
    }
    if (this.closed || this.current || !this.fileExists()) {
      return Promise.resolve()
    }
    const filename = this.host.path()
    this.startupPreparation = prepareOrchestrationSchemaOffMain(filename).then(
      (preinitialized) => {
        if (!this.closed && !this.current) {
          this.preparedSchema = preinitialized ?? undefined
        }
      },
      () => undefined
    )
    return this.startupPreparation
  }

  get servicesStarted(): boolean {
    return this.startedServices
  }

  get closedForQuit(): boolean {
    return this.closed
  }

  fileExists(): boolean {
    return existsSync(this.host.path())
  }

  /** Receipt-only access: opens the handle without starting maintenance timers or orchestration recovery. */
  openForReceipts(): OrchestrationDb {
    if (this.closed) {
      throw new Error('The orchestration database is closed for quit.')
    }
    // Defer until userData is final; tests can inject an in-memory DB.
    if (!this.current) {
      const db = constructOrchestrationDb(this.host.path(), {
        preinitialized: this.takePreparedSchema()
      })
      this.current = db
      // Preserve off-main-thread WAL checkpointing for receipt writes without arming an idle 5s poll timer.
      const checkpoints = checkpointOffMainThread(db, { pollWhenIdle: false })
      this.checkpoints = checkpoints
      let receiptWrites = 0
      db.receiptWriteListener = () => {
        if (this.current === db && ++receiptWrites % 64 === 0) {
          checkpoints.nudge()
        }
      }
    }
    return this.current
  }

  open(): OrchestrationDb {
    const db = this.openForReceipts()
    if (!this.startedServices) {
      const filename = this.host.path()
      const maintenance = new OrchestrationDbMaintenance(
        db,
        (dispatchId) => isReleasedChatReadable(db, dispatchId),
        this.host.liveness,
        filename,
        this.checkpoints,
        this.host.getItemDispatchHolds
      )
      this.maintenance = maintenance
      try {
        maintenance.start()
      } catch (error) {
        this.maintenance = undefined
        void maintenance.stop()
        throw error
      }
      this.startedServices = true
      this.host.startServices(db)
    }
    return db
  }

  /** Opened only if it already exists; a receipt-only DB stays unpromoted until orchestration data exists. */
  openExisting(): OrchestrationDb | null {
    if (this.closed || !this.exists()) {
      return null
    }
    const db = this.openForReceipts()
    return !this.startedServices && hasOrchestrationState(db) ? this.open() : db
  }

  /** Receipt-only access when the database already exists; starts no maintenance timers. */
  openExistingForReceipts(): OrchestrationDb | null {
    if (this.closed) {
      return null
    }
    return this.exists() ? this.openForReceipts() : null
  }

  private exists(): boolean {
    return Boolean(this.current || (this.fileExists() && orchestrationDbClassLoaded()))
  }

  private takePreparedSchema(): OrchestrationSchemaFingerprint | undefined {
    const prepared = this.preparedSchema
    this.preparedSchema = undefined
    if (!prepared) {
      cancelOrchestrationSchemaPreparation(this.host.path())
    }
    return prepared
  }

  /** `resetReaders` runs between the two databases, while the old one is still the current one. */
  replace(db: OrchestrationDb, resetReaders: () => void): void {
    void this.stopMaintenance()
    this.startedServices = true
    resetReaders()
    this.current = db
  }

  /** Desktop only: only the desktop quit converts the file. */
  allowConversion(): void {
    this.conversionAllowed = true
  }

  /**
   * At the end of a clean quit or host stop, when no cache can be read again: returns an incremental file's
   * free pages, or, with `convert` on a desktop, switches a small legacy file to incremental auto-vacuum (3 tries per file).
   */
  async maintainForQuit(convert: boolean): Promise<IncrementalConversion> {
    cancelOrchestrationSchemaPreparation(this.host.path())
    this.startupPreparation = undefined
    this.preparedSchema = undefined
    this.host.stopDelivery()
    const db = this.current
    if (!db || db.db.isTransaction) {
      return { kind: 'none' }
    }
    const filename = this.host.path()
    const { convertToIncrementalAtQuit, legacyLiveBytes, mayConvertAtQuit } =
      await import('./maintenance/orchestration-db-incremental-conversion')
    const liveBytes = legacyLiveBytes(db.db)
    if (liveBytes === null) {
      const reclaimed = this.maintenance
        ? await this.maintenance.reclaimFreePagesAtQuit()
        : await reclaimOrchestrationFreePagesAtQuit(db, this.checkpoints)
      return reclaimed ? { kind: 'reclaimed', ...reclaimed } : { kind: 'none' }
    }
    if (!convert || !this.conversionAllowed || !(await mayConvertAtQuit(filename, liveBytes))) {
      return { kind: 'none' }
    }
    return convertToIncrementalAtQuit(filename, async (childHoldsFile) => {
      // Never reopened: a write through a kept reference now fails instead of waiting on the VACUUM.
      this.closed = true
      this.startedServices = false
      this.host.releaseForConversion()
      this.current = null
      await Promise.all([this.stopMaintenance(), closeOrchestrationReader()])
      // As the last connection its close would checkpoint on main; the process exits with it open instead.
      if (childHoldsFile()) {
        db.close()
      }
    })
  }

  private stopMaintenance(): Promise<unknown> {
    cancelOrchestrationSchemaPreparation(this.host.path())
    this.startupPreparation = undefined
    this.preparedSchema = undefined
    const maintenance = this.maintenance?.stop() ?? Promise.resolve()
    const checkpoints = this.checkpoints?.stop() ?? Promise.resolve()
    this.maintenance = undefined
    this.checkpoints = undefined
    return Promise.all([maintenance, checkpoints])
  }
}
