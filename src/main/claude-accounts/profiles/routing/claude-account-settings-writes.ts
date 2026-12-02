import { isAbsolute, join, relative, sep } from 'node:path'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'

const queues = new Map<string, Promise<void>>()
/** Writers queued for the turn and not yet holding it. */
let waiting = 0

/**
 * Orca's writers of account folders' settings.json take turns: theme sync on main and the
 * settings worker each read, merge and save the whole file, so overlapping runs would drop each
 * other's keys. Both start from main, and the single-instance lock keeps any other Orca out of
 * this data folder, so an in-process queue covers every Orca writer.
 */
export function serializeClaudeAccountSettingsWrites<T>(write: () => Promise<T>): Promise<T> {
  waiting++
  return runKeyedSerializedOperation(queues, 'settings.json', () => {
    waiting--
    return write()
  })
}

/** Whether another writer is queued for the turn, so a long holder should hand it over. */
export function claudeAccountSettingsWriterWaiting(): boolean {
  return waiting > 0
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

/**
 * Resolves true once Orca's writer turn is held, held until `until` settles. Resolves false, and
 * stops waiting for the turn, when `until` settles first: a setup worker that has exited.
 */
export function holdClaudeAccountSettingsWrites(until: Promise<unknown>): Promise<boolean> {
  return new Promise((resolve) => {
    let state: 'queued' | 'held' | 'withdrawn' = 'queued'
    const withdraw = (): void => {
      if (state === 'queued') {
        state = 'withdrawn'
        waiting--
        resolve(false)
      }
    }
    void until.then(withdraw, withdraw)
    waiting++
    void runKeyedSerializedOperation(queues, 'settings.json', async () => {
      if (state === 'withdrawn') {
        return
      }
      state = 'held'
      waiting--
      resolve(true)
      await until.catch(() => {})
    })
  })
}
