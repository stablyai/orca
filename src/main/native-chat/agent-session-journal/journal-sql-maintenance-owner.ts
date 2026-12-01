import { JournalSqlBackgroundMaintenance } from './journal-sql-background-maintenance'
import { JournalLegacyRetirement } from './journal-legacy-retirement'
import { JournalVacuumCompactionPass } from './journal-vacuum-compaction-pass'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalBackgroundConversions } from './journal-sql-conversions'
import type { JournalSqlActivity } from './journal-sql-activity'
import type { JournalVacuumCompactionResult } from './database/journal-domain-vacuum-compaction'

/**
 * One background owner per store. A writable store's owner also retires its original journal
 * (`legacySource` is its state directory) between units, at the same idle boundary and pacing.
 */
export function createJournalSqlMaintenance(
  writer: Pick<JournalSqlOwner, 'maintain' | 'onStoredOutputWrites'>,
  readers: JournalSqlReaderPool,
  conversions: JournalBackgroundConversions,
  activity: JournalSqlActivity,
  options: {
    onMaintenanceError: (error: unknown, sessionId?: string) => void
    onMaintenanceTick?: () => void
    idleQuiesceMs?: number
    runVacuumCompaction?: (options: {
      allowTrailingNewRows: boolean
      minCursorRowId?: number
    }) => Promise<JournalVacuumCompactionResult>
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
    if (options.runVacuumCompaction) {
      maintenance.vacuumCompaction = new JournalVacuumCompactionPass(
        writer,
        activity,
        options.runVacuumCompaction,
        maintenance.stopped.signal,
        (error) => options.onMaintenanceError(error),
        options.idleQuiesceMs
      )
    }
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
  }
  return maintenance
}
