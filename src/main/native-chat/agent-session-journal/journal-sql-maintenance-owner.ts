import { JournalSqlBackgroundMaintenance } from './journal-sql-background-maintenance'
import { JournalLegacyRetirement } from './journal-legacy-retirement'
import { journalDomainDatabasePath } from './database/journal-host-database'
import {
  JournalVacuumCompactionPass,
  type JournalVacuumCompactionPassOptions
} from './journal-vacuum-compaction-pass'
import { removeRetiredCompactionFilesAsync } from './journal-vacuum-worker-runner'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalBackgroundConversions } from './journal-sql-conversions'
import type { JournalSqlActivity } from './journal-sql-activity'

const COMPACTION_INTERVAL = 6 * 60 * 60_000

export async function runJournalPeriodicMaintenance(
  maintenance: JournalSqlBackgroundMaintenance
): Promise<void> {
  const state = await maintenance.writer.maintain({ kind: 'compaction-state' })
  if (
    !state ||
    typeof state !== 'object' ||
    !('kind' in state) ||
    state.kind !== 'compaction-state'
  ) {
    throw new Error('journal writer returned no compaction state')
  }
  const now = Date.now()
  if (state.completedAt === null || now - state.completedAt >= COMPACTION_INTERVAL) {
    await maintenance.pages({ kind: 'event-tail-prune', now })
    if (!maintenance.stopped.signal.aborted) {
      await maintenance.writer.maintain({ kind: 'compaction-complete', now: Date.now() })
    }
  }
  await maintenance.pages({ kind: 'page-reclaim' }, maintenance.reclaim)
  await maintenance.storedOutput.tick(maintenance)
  await maintenance.derivedJsonCleanup.tick((page, limit) => maintenance.pages(page, limit))
}

/**
 * One background owner per store. A writable store's owner also retires its original journal
 * (`legacySource` is its state directory) and stages one-time compaction between units.
 */
export function createJournalSqlMaintenance(
  writer: Pick<
    JournalSqlOwner,
    | 'maintain'
    | 'onStoredOutputWrites'
    | 'onWriterMutation'
    | 'prepareVacuumSnapshot'
    | 'stageVacuumSnapshot'
  >,
  readers: JournalSqlReaderPool,
  conversions: JournalBackgroundConversions,
  activity: JournalSqlActivity,
  options: {
    onMaintenanceError: (error: unknown, sessionId?: string) => void
    onMaintenanceTick?: () => void
    vacuumCompaction?: JournalVacuumCompactionPassOptions
  },
  legacySource: string | null
): JournalSqlBackgroundMaintenance {
  const maintenance = new JournalSqlBackgroundMaintenance(
    writer,
    readers,
    conversions,
    activity,
    options.onMaintenanceError,
    options.onMaintenanceTick
  )
  // Writes turned back on: the saved-output pass resumes from its cursor.
  writer.onStoredOutputWrites = (enabled) => enabled && maintenance.storedOutput.resume()
  if (legacySource !== null) {
    const retirement = new JournalLegacyRetirement(
      legacySource,
      writer,
      readers,
      // A conversion the proof waits on keeps periodic cleanup running, as idle conversion does.
      { ensure: (id, foreground) => maintenance.serviceWhile(conversions.ensure(id, foreground)) },
      () => maintenance.boundary(),
      options.onMaintenanceError,
      undefined,
      undefined,
      (started) => maintenance.rest(started)
    )
    maintenance.stopped.signal.addEventListener('abort', () => retirement.stop(), { once: true })
    maintenance.legacy = retirement

    const vacuum = new JournalVacuumCompactionPass(
      journalDomainDatabasePath(legacySource),
      writer,
      activity,
      maintenance.stopped.signal,
      (error) => options.onMaintenanceError(error),
      {
        ...options.vacuumCompaction,
        onResume: () => {
          options.vacuumCompaction?.onResume?.()
          maintenance.resumeFromVacuum()
        }
      }
    )
    writer.onWriterMutation = (reopen) => vacuum.noteWriterMutation(reopen)
    maintenance.vacuumCompaction = vacuum
    void removeRetiredCompactionFilesAsync(legacySource)
  }
  return maintenance
}
