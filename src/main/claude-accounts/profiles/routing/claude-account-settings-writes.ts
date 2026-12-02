import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'

const queues = new Map<string, Promise<void>>()

/**
 * Orca's writers of account folders' settings.json, one at a time: theme sync on main and the
 * account setup worker each read, merge and save the whole file, so overlapping runs would drop
 * each other's keys. Both are started from main, and the single-instance lock keeps any other
 * Orca process out of this data folder, so an in-process queue covers every Orca writer.
 */
export function serializeClaudeAccountSettingsWrites<T>(write: () => Promise<T>): Promise<T> {
  return runKeyedSerializedOperation(queues, 'settings.json', write)
}
