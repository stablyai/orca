import { JournalSqlBackgroundMaintenance } from './journal-sql-background-maintenance'
import { JournalLegacyRetirement } from '../legacy-retirement/journal-legacy-retirement'
import { getLegacyJournalRetirementRelay } from '../legacy-retirement/journal-legacy-retirement-relay'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import type { JournalBackgroundConversions } from '../conversion/journal-sql-conversions'
import type { JournalSqlActivity } from './journal-sql-activity'

/**
 * One background owner per store. A writable store's owner also retires its original journal
 * (`legacySource` is its state directory) between units, at the same idle boundary and pacing.
 */
export function createJournalSqlMaintenance(
  writer: Pick<
    JournalSqlOwner,
    'maintain' | 'onStoredOutputWrites' | 'startDeferredIndexes' | 'mutationGeneration'
  >,
  readers: JournalSqlReaderPool,
  conversions: JournalBackgroundConversions,
  activity: JournalSqlActivity,
  options: {
    onMaintenanceError: (error: unknown, sessionId?: string) => void
    onMaintenanceTick?: () => void
  },
  legacySource: string | null
): JournalSqlBackgroundMaintenance {
  const maintenance = new JournalSqlBackgroundMaintenance(
    writer,
    readers,
    conversions,
    activity,
    options.onMaintenanceError,
    () => {
      getLegacyJournalRetirementRelay()?.refreshClaimLease()
      options.onMaintenanceTick?.()
    }
  )
  // Writes turned back on: the saved-output pass resumes from its cursor.
  writer.onStoredOutputWrites = (enabled) => enabled && maintenance.storedOutput.resume()
  if (legacySource !== null) {
    const retirement = new JournalLegacyRetirement({
      directory: legacySource,
      writer,
      readers,
      // A conversion the proof waits on keeps periodic cleanup running, as idle conversion does.
      conversions: {
        ensure: (id, foreground) => maintenance.serviceWhile(conversions.ensure(id, foreground))
      },
      boundary: () => maintenance.boundary(),
      report: options.onMaintenanceError,
      rest: (started) => maintenance.rest(started)
    })
    maintenance.stopped.signal.addEventListener('abort', () => retirement.stop(), { once: true })
    maintenance.legacy = retirement
    const start = maintenance.start.bind(maintenance)
    maintenance.start = () => {
      if (!maintenance.stopped.signal.aborted) {
        writer.startDeferredIndexes()
      }
      return start()
    }
  }
  return maintenance
}
