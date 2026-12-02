import { isAbsolute, join, relative, sep } from 'node:path'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'

const queues = new Map<string, Promise<void>>()

/**
 * Orca's writers of account folders' settings.json take turns: theme sync on main and the
 * settings worker each read, merge and save the whole file, so overlapping runs would drop each
 * other's keys. Both start from main, and the single-instance lock keeps any other Orca out of
 * this data folder, so an in-process queue covers every Orca writer.
 */
export function serializeClaudeAccountSettingsWrites<T>(write: () => Promise<T>): Promise<T> {
  return runKeyedSerializedOperation(queues, 'settings.json', write)
}

/** True for `<dataRoot>/claude-profiles/<id>/home`, an account folder Orca manages. */
export function isClaudeProfileHome(dataRoot: string, dir: string): boolean {
  const path = relative(join(dataRoot, 'claude-profiles'), dir)
  const parts = path.split(sep)
  return (
    !isAbsolute(path) &&
    parts.length === 2 &&
    parts[1] === 'home' &&
    parts[0] !== '' &&
    parts[0] !== '..'
  )
}

/** Resolves once Orca's writer turn is held; it is held until `until` settles. */
export function holdClaudeAccountSettingsWrites(until: Promise<unknown>): Promise<void> {
  return new Promise((held) => {
    void serializeClaudeAccountSettingsWrites(async () => {
      held()
      await until.catch(() => {})
    })
  })
}
