import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { rustPtyHostMountCandidates } from './rust-pty-binary-path'
import type { WorkerEntryLayout } from '../../worker-threads/worker-thread-entry-path'

const COPY_DIR_PREFIX = 'terminal-host-'
// Another daemon may be about to start a copy made moments ago.
const COPY_MIN_AGE_MS = 24 * 60 * 60 * 1000

async function holds(path: string, bytes: Buffer): Promise<boolean> {
  try {
    return (await readFile(path)).equals(bytes)
  } catch {
    return false
  }
}

/** A running host keeps its deleted file, and a later start copies it again. */
async function removeOldCopies(runtimeDir: string, keep: string): Promise<void> {
  for (const name of await readdir(runtimeDir)) {
    const path = join(runtimeDir, name)
    if (
      name.startsWith(COPY_DIR_PREFIX) &&
      name !== keep &&
      Date.now() - (await stat(path)).mtimeMs > COPY_MIN_AGE_MS
    ) {
      await rm(path, { recursive: true, force: true })
    }
  }
}

/** The static host binary, copied out of an AppImage whose full unpacked copy is late or impossible. */
export async function copyRustPtyHostOffMount(
  runtimeDir: string,
  layout?: WorkerEntryLayout
): Promise<string | null> {
  for (const source of rustPtyHostMountCandidates(layout)) {
    try {
      const bytes = await readFile(source)
      const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 24)
      const dir = join(runtimeDir, `${COPY_DIR_PREFIX}${digest}`)
      const target = join(dir, basename(source))
      if (!(await holds(target, bytes))) {
        const staged = `${target}.${process.pid}.tmp`
        try {
          await mkdir(dir, { recursive: true, mode: 0o700 })
          await writeFile(staged, bytes, { mode: 0o700 })
          await rename(staged, target)
        } finally {
          await rm(staged, { force: true })
        }
      }
      // Fails on a noexec disk, where no copy can run.
      await access(target, fsConstants.X_OK)
      void removeOldCopies(runtimeDir, basename(dir)).catch(() => {})
      return target
    } catch {
      // Try next candidate.
    }
  }
  return null
}
