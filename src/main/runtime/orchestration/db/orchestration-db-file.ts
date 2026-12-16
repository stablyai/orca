import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** The desktop's orchestration database inside a profile's userData directory. */
export function orchestrationDbFile(userDataPath: string): string {
  return join(userDataPath, 'orchestration.db')
}

/** Copies a corrupt database and its WAL sidecars aside under one timestamped name, closes the
 *  connection, then removes the originals; returns that name. */
export function setAsideUnusableOrchestrationDb(dbPath: string, close: () => void): string {
  const aside = `${dbPath}.corrupt-${Date.now()}`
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
