import type { StoreParts } from '../../loading-store/store-parts'
import {
  listReadableOrcadMigrationCutovers,
  setOrcadMigrationJournalChangeListener
} from '../cutover-journals/orcad-migration-cutover-journal'

export function installOrcadMigrationScrollbackRetention(
  userDataPath: string,
  sources: Pick<StoreParts['orcadSourceExport'], 'syncOrcadMigrationScrollbackRetention'>
): void {
  const sync = (path: string): void => {
    try {
      // Retain bytes until durable commit/abort; closed tabs must still upload on retry.
      const { cutovers, damaged } = listReadableOrcadMigrationCutovers(path)
      const pending = cutovers.filter(
        (cutover) => cutover.phase === 'source-fenced' || cutover.phase === 'destination-staged'
      )
      sources.syncOrcadMigrationScrollbackRetention(
        pending.map((cutover) => cutover.manifest),
        // A damaged journal keeps whatever is held; releasing on a guess could lose bytes.
        damaged.length === 0
      )
    } catch (error) {
      console.warn('[orcad-migration] Could not sync scrollback retention:', error)
    }
  }
  setOrcadMigrationJournalChangeListener(sync)
  sync(userDataPath)
}
