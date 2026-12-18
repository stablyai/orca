import { JournalSqlBackgroundMaintenance } from './journal-sql-background-maintenance'
import { JournalLegacyRetirement } from './journal-legacy-retirement'
import { getLegacyJournalRetirementRelay } from './journal-legacy-retirement-relay'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalBackgroundConversions } from './journal-sql-conversions'
import type { JournalSqlActivity } from './journal-sql-activity'
import { createJournalBotMigrationOps } from './database/journal-bot-migration-ops'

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
) {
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
    const start = maintenance.start.bind(maintenance)
    maintenance.start = () => {
      if (!maintenance.stopped.signal.aborted) {
        writer.startDeferredIndexes()
      }
      return start()
    }
  }
  return Object.assign(maintenance, {
    botMigration: createJournalBotMigrationOps(
      writer,
      readers,
      (id) => conversions.ensure(id),
      activity,
      () => {
        if (maintenance.stopped.signal.aborted) {
          throw new Error('journal database is closed')
        }
      },
      legacySource === null
    )
  })
}
