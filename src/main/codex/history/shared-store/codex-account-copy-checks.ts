import { type BigIntStats, lstatSync, readdirSync, realpathSync, rmdirSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

/** A rollout copy the walk found, with both files' keys as lstat saw them. */
export type CopyCandidate = {
  copy: string
  original: string
  copyKey: string
  size: number
}

/** A copy renamed into the trash: `from` is its home-relative place, where it goes back. */
/** `size`: the copy's size as listed, which the launch's read budget admitted. */
export type TrashedCopy = { trashed: string; from: string; original: string; size: number }

/** A trashed copy whose compare passed, with both files' keys as compared. */
export type ComparedCopy = TrashedCopy & { copyKey: string; originalKey: string }

// Inode, size, mtime and ctime: any write, replace or compression since the check changes one.
export function fileKey(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
}

export function lstatOrNull(path: string): BigIntStats | null {
  try {
    return lstatSync(path, { bigint: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** No folder between the home and `path`, nor `path` itself, is a link (or a Windows junction). */
export function hasNoLinkBelowHome(accountHome: string, path: string): boolean {
  const parts = relative(accountHome, path).split(/[\\/]/)
  if (parts.length === 0 || parts[0] === '..' || parts[0] === '') {
    return false
  }
  let current = accountHome
  for (const part of parts) {
    current = join(current, part)
    const stats = lstatOrNull(current)
    if (!stats || stats.isSymbolicLink()) {
      return false
    }
  }
  return true
}

/**
 * Whether `path`'s folder is where it says under `root`, on `root`'s own volume: no link anywhere
 * above it and nothing mounted between. A folder elsewhere can't be trusted to the root's checks.
 */
export function isInsideHome(root: string, path: string): boolean {
  return insideHomeCheck(root)(path)
}

/** `isInsideHome` for many paths: the root and each folder are resolved once. */
export function insideHomeCheck(root: string): (path: string) => boolean {
  let base: { path: string; dev: bigint } | null = null
  const folders = new Map<string, boolean>()
  return (path) => {
    const folder = dirname(path)
    let inside = folders.get(folder)
    if (inside === undefined) {
      try {
        const real = base?.path ?? realpathSync(root)
        base ??= { path: real, dev: lstatSync(real, { bigint: true }).dev }
        inside =
          realpathSync(folder) === join(base.path, relative(root, folder)) &&
          lstatSync(folder, { bigint: true }).dev === base.dev
      } catch {
        inside = false
      }
      folders.set(folder, inside)
    }
    return inside
  }
}

/** Uncached: `path` sits where it says under `root`, and the file itself is on `root`'s device. */
export function sameVolumeAs(root: string, path: string, stats: BigIntStats): boolean {
  try {
    return (
      isInsideHome(root, path) && stats.dev === lstatSync(realpathSync(root), { bigint: true }).dev
    )
  } catch {
    return false
  }
}

const THREAD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/**
 * With Codex's lock coordination held in `lockFolders`, a thread lock file still there is held by
 * a live Codex (any user): that thread, the copy's or the original's, may be written. A name with
 * no thread id, or a lock folder that can't be read, proves nothing.
 */
/** The thread IDs in a rollout's name, which name its writer locks. */
export function threadIdsOf(copy: string): string[] {
  return basename(copy).toLowerCase().match(THREAD_ID) ?? []
}

export function isThreadBusy(copy: string, lockFolders: readonly string[]): boolean {
  const ids = threadIdsOf(copy)
  if (ids.length === 0) {
    return true
  }
  try {
    return lockFolders.some((folder) => ids.some((id) => lstatOrNull(join(folder, `${id}.lock`))))
  } catch {
    return true
  }
}

/**
 * Whether only this user could write the copy: owned by them, with no group or other write bit.
 * Unprivileged `lsof` can't see other users' processes; these can't open the copy to append.
 */
export function onlyOwnerWrites(stats: BigIntStats): boolean {
  if (process.platform === 'win32') {
    return true
  }
  return stats.uid === BigInt(process.getuid?.() ?? -1) && (stats.mode & 0o022n) === 0n
}

// A copy another user could write, or that shares its bytes under another name, is never removed.
export function safeToRemove(
  accountHome: string,
  path: string,
  stats: BigIntStats | null
): boolean {
  return (
    !!stats?.isFile() &&
    stats.nlink === 1n &&
    onlyOwnerWrites(stats) &&
    isInsideHome(accountHome, path) &&
    hasNoLinkBelowHome(accountHome, path)
  )
}

export function removeEmptyFolders(folder: string): void {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      removeEmptyFolders(join(folder, entry.name))
    }
  }
  try {
    rmdirSync(folder)
  } catch {
    // Not empty, or held: it stays.
  }
}
