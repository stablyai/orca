import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** The desktop's orchestration database inside a profile's userData directory. */
export function orchestrationDbFile(userDataPath: string): string {
  return join(userDataPath, 'orchestration.db')
}

const recoveryPrefix = (dbPath: string): string => `${dbPath}.corrupt-`

/** Chats older than a database replacement may have lost their worker or teammate record. */
export async function lastOrchestrationDbRecovery(dbPath: string): Promise<number> {
  if (dbPath === ':memory:') {
    return 0
  }
  const prefix = recoveryPrefix(basename(dbPath))
  let last = 0
  for (const file of await readdir(dirname(dbPath))) {
    if (file.startsWith(prefix)) {
      const time = Number(file.slice(prefix.length))
      if (Number.isSafeInteger(time)) {
        last = Math.max(last, time)
      }
    }
  }
  return last
}

/** Copies a corrupt database and its WAL sidecars aside under one timestamped name, closes the
 *  connection, then removes the originals; returns that name. */
export function setAsideUnusableOrchestrationDb(dbPath: string, close: () => void): string {
  const aside = `${recoveryPrefix(dbPath)}${Date.now()}`
  const suffixes = ['', '-wal', '-shm']
  for (const suffix of suffixes) {
    if (existsSync(`${dbPath}${suffix}`)) {
      copyFileSync(`${dbPath}${suffix}`, `${aside}${suffix}`)
    }
  }
  // Copy first: closing checkpoints the WAL into the main file and deletes it. Remove after, for Windows locks.
  close()
  for (const suffix of suffixes) {
    rmSync(`${dbPath}${suffix}`, { force: true })
  }
  return aside
}
