import type { StoreParts } from '../../loading-store/store-parts'
import {
  listOrcadMigrationSourceCutovers,
  setOrcadMigrationJournalChangeListener
} from '../cutover-journals/orcad-migration-cutover-journal'

export function installOrcadMigrationScrollbackRetention(
  userDataPath: string,
  sources: Pick<StoreParts['orcadSourceExport'], 'syncOrcadMigrationScrollbackRetention'>
): void {
  const sync = (path: string): void => {
    try {
      // Retain bytes until durable commit/abort; closed tabs must still upload on retry.
      const pending = listOrcadMigrationSourceCutovers(path).filter(
        (cutover) => cutover.phase === 'source-fenced' || cutover.phase === 'destination-staged'
      )
      sources.syncOrcadMigrationScrollbackRetention(pending.map((cutover) => cutover.manifest))
    } catch (error) {
      // An unreadable journal keeps whatever is held; releasing on a guess could lose bytes.
      console.warn('[orcad-migration] Could not sync scrollback retention:', error)
    }
  }
  setOrcadMigrationJournalChangeListener(sync)
  sync(userDataPath)
}
