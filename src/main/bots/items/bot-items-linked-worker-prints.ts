// Revisions and the per-Dispatch write log that tell whether a kept linked-worker read is still current;
// the batched fingerprint reads themselves live in bot-items-linked-worker-print-reads.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readOrchestrationCacheExternalVersion } from '../../runtime/orchestration/db/cache-revisions/orchestration-cache-revisions'

/** The dock facts' revision, which every change to them bumps; null when unreadable. */
export function dockRevision(db: OrchestrationDb): number | null {
  try {
    const row = db.db.prepare('SELECT revision FROM worker_dock_revision WHERE id = 1').get()
    return typeof row?.revision === 'number' ? row.revision : null
  } catch {
    return null
  }
}

/** Logical external revision for linked-worker tables; null when unreadable. */
export function linkedWorkerRevision(db: OrchestrationDb): string | null {
  try {
    return readOrchestrationCacheExternalVersion(db.db, 'linked_worker_states')
  } catch {
    return null
  }
}

/** Bound per-dispatch write sequence tracking; older sequences conservatively reject stale admission. */
const MAX_TRACKED_WRITE_SEQS = 4_096

/** Monotonic per-dispatch write log covering the full read -> deferred keep -> keepLater window. */
export class DispatchWriteSequenceTracker {
  private seq = 0
  private evictedSeq = 0
  private readonly lastSeqByDispatchId = new Map<string, number>()

  current(): number {
    return this.seq
  }

  record(dispatchId: string): void {
    this.seq += 1
    this.lastSeqByDispatchId.delete(dispatchId)
    this.lastSeqByDispatchId.set(dispatchId, this.seq)
    if (this.lastSeqByDispatchId.size > MAX_TRACKED_WRITE_SEQS) {
      const oldest = this.lastSeqByDispatchId.entries().next()
      if (!oldest.done) {
        this.lastSeqByDispatchId.delete(oldest.value[0])
        this.evictedSeq = Math.max(this.evictedSeq, oldest.value[1])
      }
    }
  }

  hasWriteSince(ids: readonly string[], sinceSeq: number): boolean {
    if (this.seq === sinceSeq) {
      return false
    }
    if (sinceSeq < this.evictedSeq) {
      return true
    }
    for (const id of ids) {
      const seq = this.lastSeqByDispatchId.get(id)
      if (seq !== undefined && seq > sinceSeq) {
        return true
      }
    }
    return false
  }
}
