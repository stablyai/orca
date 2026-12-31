import type { JournalSqlDatabase } from '../agent-session-journal/database/journal-sql-database'
import type {
  RewindCheckpointEffect,
  RewindCheckpointEffectValues,
  RewindCheckpointRead,
  RewindCheckpointReadValues,
  RewindCheckpointRow,
  RewindCheckpointStorage
} from './rewind-checkpoint-schema'

export type { RewindCheckpointRow, RewindCheckpointStorage }

export type RewindCheckpointJournalDatabase = Pick<
  JournalSqlDatabase,
  'readOnly' | 'isClosed' | 'effects'
> & {
  readers: Pick<JournalSqlDatabase['readers'], 'database'>
}

/** Async main-thread client for rewind checkpoints; all SQLite work runs on the journal worker threads. */
export function rewindCheckpointStorage(
  database: RewindCheckpointJournalDatabase
): RewindCheckpointStorage {
  return {
    get readOnly() {
      return database.readOnly
    },
    get isClosed() {
      return database.isClosed
    },
    async read<O extends RewindCheckpointRead>(
      operation: O,
      signal?: AbortSignal
    ): Promise<RewindCheckpointReadValues[O['kind']]> {
      const result = await database.readers.database(
        { kind: 'rewind-checkpoints', operation },
        signal ? { signal } : undefined
      )
      if (result.kind !== 'rewind-checkpoints') {
        throw new Error('missing rewind-checkpoint read result')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker evaluates exactly this named operation.
      return result.value as RewindCheckpointReadValues[O['kind']]
    },
    async write<O extends RewindCheckpointEffect>(
      operation: O
    ): Promise<RewindCheckpointEffectValues[O['kind']]> {
      const [result] = await database.effects([{ kind: 'rewind-checkpoints', operation }])
      if (!result || typeof result !== 'object' || !('rewindCheckpoints' in result)) {
        throw new Error('missing rewind-checkpoint effect acknowledgement')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the acknowledged effect evaluates exactly this named operation.
      return result.rewindCheckpoints as RewindCheckpointEffectValues[O['kind']]
    }
  }
}
