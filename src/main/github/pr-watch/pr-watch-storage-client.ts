import type { JournalSqlDatabase } from '../../native-chat/agent-session-journal/database/journal-sql-database'
import type {
  PRWatchEffect,
  PRWatchEffectValues,
  PRWatchRead,
  PRWatchReadValues,
  PRWatchStorage
} from './pr-watch-storage'

const storageByDatabase = new WeakMap<JournalSqlDatabase, PRWatchStorage>()

export function prWatchStorage(database: JournalSqlDatabase): PRWatchStorage {
  const existing = storageByDatabase.get(database)
  if (existing) {
    return existing
  }
  const storage: PRWatchStorage = {
    get readOnly() {
      return database.readOnly
    },
    get isClosed() {
      return database.isClosed
    },
    async read<O extends PRWatchRead>(operation: O): Promise<PRWatchReadValues[O['kind']]> {
      const result = await database.readers.database({ kind: 'pr-watch', operation })
      if (result.kind !== 'pr-watch') {
        throw new Error('missing PR-watch read result')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker evaluates exactly this named operation.
      return result.value as PRWatchReadValues[O['kind']]
    },
    async write<O extends PRWatchEffect>(operation: O): Promise<PRWatchEffectValues[O['kind']]> {
      const [result] = await database.effects([{ kind: 'pr-watch', operation }])
      if (!result || typeof result !== 'object' || !('prWatch' in result)) {
        throw new Error('missing PR-watch effect acknowledgement')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the acknowledged effect evaluates exactly this named operation.
      return result.prWatch as PRWatchEffectValues[O['kind']]
    }
  }
  storageByDatabase.set(database, storage)
  return storage
}
