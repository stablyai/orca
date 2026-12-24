// Fixed log text throughout: an error names the file, and nothing about the value belongs in a log.
import { rmSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

// Long enough for the requester to read it; it is in the vault when kept.
export const SECRET_REQUEST_FILE_TTL_MS = 10 * 60_000

// Removed only by their own timer: the sweep's wall-clock age can jump ahead of it.
export const liveStagedFiles = new Set<string>()

export function secretRequestFolder(): string {
  return join(getProfileUserDataPath(), 'secret-requests')
}

export function removeStaged(path: string): Promise<void> {
  return rm(path, { force: true }).catch(() => {
    console.warn('[secret-requests] Could not remove a staged secret file; the next sweep retries.')
  })
}

export async function sweepStaged(folder: string, now: number): Promise<void> {
  const names = await readdir(folder).catch(() => [])
  await Promise.all(
    names.map(async (name) => {
      const path = join(folder, name)
      const info = await stat(path).catch(() => null)
      if (info && !liveStagedFiles.has(path) && now - info.mtimeMs > SECRET_REQUEST_FILE_TTL_MS) {
        await removeStaged(path)
      }
    })
  )
}

let exitCleanup = false

/** Protects `path` from sweeps until its timer fires; a clean exit removes it, as nobody will read it. */
export function trackStaged(path: string): void {
  liveStagedFiles.add(path)
  if (exitCleanup) {
    return
  }
  exitCleanup = true
  process.once('exit', () => {
    for (const file of liveStagedFiles) {
      try {
        rmSync(file, { force: true })
      } catch {
        // A crash leaves files too; the next start's sweep removes them.
      }
    }
  })
}

/** Run once at host start: removes files an earlier run left, now and once the newest is past its time. */
export function sweepSecretRequestFiles(folder: () => string = secretRequestFolder): void {
  const run = (): void => {
    void Promise.resolve()
      .then(() => sweepStaged(folder(), Date.now()))
      .catch(() => undefined)
  }
  run()
  const later = setTimeout(run, SECRET_REQUEST_FILE_TTL_MS + 1_000)
  later.unref?.()
}
