import { isSafeOwnedDirectory } from '../../shared/secure-storage/owned-private-directory'

import { lstat, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal'
import { openDirectory, type DirectoryHandle } from '../../shared/open-directory'

const SWEEP_CONCURRENCY = 8

type CleanupResult = 'failed' | 'fresh' | 'ignored' | 'removed'

export type OwnedDirectorySweepResult = {
  complete: boolean
  hasFailures: boolean
  hasFreshDirectories: boolean
  hasRemovals: boolean
}

/** Per-user, so one account cannot hand another a root it controls in a shared temp dir. */
export function getOwnedTempStagingRoot(tempRoot: string, rootName: string): string {
  const uidSuffix = typeof process.getuid === 'function' ? `-${process.getuid()}` : ''
  return join(tempRoot, `${rootName}${uidSuffix}`)
}

/** Create the root if needed; false when what is there is not a private directory we own. */
export async function ensureOwnedTempStagingRoot(stagingRoot: string): Promise<boolean> {
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 })
  return isSafeOwnedDirectory(await lstat(stagingRoot))
}

export function isDirectChild(parent: string, candidate: string): boolean {
  return dirname(resolve(candidate)) === resolve(parent)
}

export function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Remove owned child directories of `root` whose mtime is at least `ttlMs` old. */
export async function sweepExpiredOwnedDirectories(
  root: string,
  options: {
    nowMs: number
    ttlMs: number
    ownsEntry: (name: string) => boolean
    entryLimit?: number
  }
): Promise<OwnedDirectorySweepResult> {
  const entryLimit = options.entryLimit ?? Number.POSITIVE_INFINITY
  let rootDir: DirectoryHandle
  try {
    rootDir = await openDirectory(root)
  } catch {
    return { complete: false, hasFailures: true, hasFreshDirectories: false, hasRemovals: false }
  }

  let complete = true
  let entriesVisited = 0
  let hasFailures = false
  let hasFreshDirectories = false
  let hasRemovals = false
  const pending = new Set<Promise<void>>()
  try {
    for await (const entry of rootDir) {
      entriesVisited += 1
      if (entry.isDirectory() && options.ownsEntry(entry.name)) {
        const candidate = join(root, entry.name)
        if (isDirectChild(root, candidate)) {
          const cleanup = cleanupDirectory(candidate, options.nowMs, options.ttlMs).then(
            (result) => {
              hasFailures ||= result === 'failed'
              hasFreshDirectories ||= result === 'fresh'
              hasRemovals ||= result === 'removed'
            }
          )
          pending.add(cleanup)
          void cleanup.finally(() => pending.delete(cleanup))
          if (pending.size >= SWEEP_CONCURRENCY) {
            await Promise.race(pending)
          }
        }
      }
      if (entriesVisited >= entryLimit) {
        complete = false
        break
      }
    }
  } catch {
    complete = false
    hasFailures = true
  } finally {
    try {
      await rootDir.close()
    } catch {
      // Directory iteration can already have closed the handle.
    }
  }
  await Promise.all(pending)
  return { complete, hasFailures, hasFreshDirectories, hasRemovals }
}

export async function removeOwnedDirectory(directory: string): Promise<void> {
  await removeTree(directory)
}

async function cleanupDirectory(
  directory: string,
  nowMs: number,
  ttlMs: number
): Promise<CleanupResult> {
  try {
    const directoryStats = await lstat(directory)
    if (!isSafeOwnedDirectory(directoryStats)) {
      return 'ignored'
    }
    if (nowMs - directoryStats.mtimeMs < ttlMs) {
      return 'fresh'
    }
    await removeOwnedDirectory(directory)
    return 'removed'
  } catch (error) {
    return isMissingPathError(error) ? 'ignored' : 'failed'
  }
}
