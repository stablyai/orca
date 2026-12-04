import type { OrchestrationDb } from '../db/orchestration-db'
import {
  installProjectionInvalidations,
  projectionDirtyKeys
} from './orchestration-projection-invalidations'
import { acknowledgeProjectionDebt, readProjectionDebt } from './orchestration-projection-debt'
import type { PresentationDispatchIndex } from './presentation-dispatch-index'
import {
  isRecentPresentationDispatch,
  readActivePresentationDispatches,
  readPresentationCompletions
} from '../db/dispatch-context/presentation-completion-source'
import { orchestrationDbFile } from '../db/reader-worker/orchestration-reader-client'
import { PresentationCompletionReader, completionTimeZone } from './presentation-completion-reader'

export class OrchestrationProjectionSnapshot {
  private version: unknown
  private zone: string | undefined
  private readonly reader: PresentationCompletionReader | undefined
  private tracking = false
  private cold = true
  private previousNow = -Infinity
  /** Counts refreshes that consumed a change, so a reader sees one another reader drained. */
  changes = 0

  constructor(
    private readonly db: OrchestrationDb,
    private readonly candidates: PresentationDispatchIndex,
    transient: boolean,
    private readonly invalidateFacts: (keys: readonly string[] | undefined) => void
  ) {
    if (!transient && orchestrationDbFile(db)) {
      this.reader = new PresentationCompletionReader(
        db,
        candidates,
        () => this.ensureTracking(),
        () => this.changes++
      )
    }
  }

  private ensureTracking(): void {
    if (!this.tracking) {
      installProjectionInvalidations(this.db)
      this.tracking = true
    }
  }

  refresh(now: number): void {
    this.ensureTracking()
    const raw = this.db.db
    raw.exec('SAVEPOINT orchestration_projection_refresh')
    try {
      const { version, queued, rebuild } = readProjectionDebt(this.db)
      const zone = completionTimeZone()
      const cold = this.cold
      const changed =
        this.cold ||
        rebuild ||
        version !== this.version ||
        zone !== this.zone ||
        now < this.previousNow
      const dirty = queued ? projectionDirtyKeys(this.db) : []
      const previousSize = this.candidates.size
      const ready = this.reader?.takeSnapshot(now, zone, rebuild, dirty)
      this.invalidateFacts(changed || ready ? undefined : dirty)
      if (ready) {
        this.candidates.clear()
        this.candidates.seed(ready.rows, now)
        this.reader?.recordInstalled(ready)
      } else if (changed && !this.reader) {
        this.candidates.clear()
        this.candidates.seed(readPresentationCompletions(this.db, now).rows, now)
      }
      if (changed || ready) {
        this.candidates.replaceActive(readActivePresentationDispatches(this.db), now)
      }
      this.candidates.refresh(now, ready ? new Set([...ready.keys, ...dirty]) : dirty)
      if (changed || ready || dirty.length > 0 || this.candidates.size !== previousSize) {
        acknowledgeProjectionDebt(this.db, this.candidates.size)
      }
      this.changes += changed || ready || dirty.length > 0 ? 1 : 0
      this.cold = false
      this.version = version
      this.zone = zone
      this.previousNow = now
      this.reader?.refresh(version, zone, cold, rebuild, ready)
      raw.exec('RELEASE orchestration_projection_refresh')
    } catch (error) {
      raw.exec('ROLLBACK TO orchestration_projection_refresh')
      raw.exec('RELEASE orchestration_projection_refresh')
      this.cold = true
      throw error
    }
  }

  seedTransaction(candidates: PresentationDispatchIndex, now: number): void {
    if (this.reader) {
      const ready = this.reader.snapshotDuringTransaction(now)
      const rows = ready?.rows ?? [...this.candidates.rows()]
      const recent = rows.filter((row) => isRecentPresentationDispatch(row, now))
      candidates.seed(recent, now)
      if (this.tracking) {
        const dirty = projectionDirtyKeys(this.db)
        candidates.refresh(now, ready ? new Set([...ready.keys, ...dirty]) : dirty)
      }
    } else {
      candidates.seed(readPresentationCompletions(this.db, now).rows, now)
    }
    candidates.replaceActive(readActivePresentationDispatches(this.db), now)
  }

  get completionRevision(): number {
    return this.reader?.revision ?? 0
  }

  /** Unread commits or a worker result the next projection will consume. */
  hasUnreadChanges(): boolean {
    if (!this.tracking || this.cold || this.reader?.hasUnreadChanges()) {
      return true
    }
    const debt = readProjectionDebt(this.db)
    return debt.queued || debt.rebuild || debt.version !== this.version
  }
}
