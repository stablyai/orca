import { randomBytes } from 'node:crypto'
import { linkSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { COPIES_TRASH_DIR } from './codex-account-history-cleanup-manifest'
import { emptyTally, type CopiesTally } from './codex-account-copies-tally'
import type { holdThreadLockFolders } from './codex-thread-writer-locks'
import {
  fileKey,
  hasNoLinkBelowHome,
  isInsideHome,
  isThreadBusy,
  threadIdsOf,
  lstatOrNull,
  safeToRemove,
  type CopyCandidate,
  type TrashedCopy
} from './codex-account-copy-checks'

// Sync file calls on purpose: this runs on the copies cleanup's own worker thread.

// Where a copy may go back: the folders sharing left copies in, never elsewhere in the home.
const RESTORE_ROOT = /^(?:sessions|archived_sessions)(?:\.\d+)?\.orca-profile-merge$/

export const homePath = (accountHome: string, path: string): string =>
  relative(accountHome, path).split(/[\\/]/).join('/')

export const busyOnWindows = (error: unknown): boolean =>
  process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES'].includes(errnoCodeOrUnknown(error))

/** The home's trash folder, made if asked; null unless it is a real folder inside the home. */
export function trashFolder(accountHome: string, create: boolean): string | null {
  const trash = join(accountHome, COPIES_TRASH_DIR)
  if (create && !lstatOrNull(trash)) {
    mkdirSync(trash, { mode: 0o700 })
  }
  const stats = lstatOrNull(trash)
  return stats?.isDirectory() &&
    hasNoLinkBelowHome(accountHome, trash) &&
    isInsideHome(accountHome, join(trash, 'x'))
    ? trash
    : null
}

/** Makes each missing folder of `parts` under `base`, one level at a time; false on a link. */
function makeFolders(base: string, parts: string[]): boolean {
  let current = base
  for (const part of parts) {
    current = join(current, part)
    if (!lstatOrNull(current)) {
      mkdirSync(current)
    }
    const stats = lstatSync(current)
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      return false
    }
  }
  return true
}

/**
 * Takes Codex's lock coordination in `lockFolders` and, while it lasts, renames each copy whose
 * thread no Codex holds and that is exactly as the walk saw it into the trash at its home path.
 * The slow checks (lsof, ACLs) ran before; under the lock only per-file lstats run, so the hold
 * stays short. `holdMs` runs from asking for the lock. A rename loses no bytes.
 */
export async function moveCopiesToTrash(
  accountHome: string,
  copies: CopyCandidate[],
  lockFolders: string[],
  holdMs: number,
  holdLocks: typeof holdThreadLockFolders,
  onHelper?: (pid: number) => void
): Promise<{ trashed: TrashedCopy[]; tally: CopiesTally; heldMs: number | null }> {
  const tally = emptyTally()
  const trashed: TrashedCopy[] = []
  let trash: string | null = null
  try {
    trash = trashFolder(accountHome, true)
  } catch {
    // Counted below.
  }
  if (!trash) {
    tally.error += copies.length
    return { trashed, tally, heldMs: null }
  }
  const releaseBy = Date.now() + holdMs
  // Only this batch's threads' locks are swept: a copy without an ID is busy anyway ('-' names none).
  const ids = [...new Set(copies.flatMap((copy) => threadIdsOf(copy.copy)))]
  const hold =
    lockFolders.length > 0
      ? await holdLocks(lockFolders, onHelper, ids.length > 0 ? ids : ['-'])
      : null
  if (!hold) {
    tally.busy += copies.length
    return { trashed, tally, heldMs: null }
  }
  const heldAt = Date.now()
  try {
    for (const [index, copy] of copies.entries()) {
      if (Date.now() >= releaseBy || !hold.stillHeld()) {
        tally.deferred += copies.length - index
        break
      }
      try {
        if (isThreadBusy(copy.copy, lockFolders)) {
          tally.busy += 1
          continue
        }
        const stats = lstatOrNull(copy.copy)
        // Unchanged since the walk, so since the open check too; the link checks go last, as a
        // folder swapped for a link would send the rename elsewhere.
        if (
          !stats ||
          fileKey(stats) !== copy.copyKey ||
          !safeToRemove(accountHome, copy.copy, stats)
        ) {
          tally.changed += 1
          continue
        }
        const from = homePath(accountHome, copy.copy)
        const parts = from.split('/')
        const target = join(trash, ...parts)
        if (!makeFolders(trash, parts.slice(0, -1)) || lstatOrNull(target)) {
          tally.error += 1
          continue
        }
        renameSync(copy.copy, target)
        trashed.push({ trashed: target, from, original: copy.original, size: copy.size })
      } catch (error) {
        // Windows: a handle opened without delete sharing, which a writer's could be.
        tally[busyOnWindows(error) ? 'open' : 'error'] += 1
      }
    }
  } finally {
    // Past the limit the helper is killed rather than awaited.
    await hold.release(Math.max(0, releaseBy - Date.now()))
  }
  return { trashed, tally, heldMs: Date.now() - heldAt }
}

/**
 * Puts a trashed copy back where it was, never over another file (a hard link fails on one that
 * exists); false when that place is taken or isn't safely inside the home.
 */
export function linkBack(accountHome: string, trashed: string, from: string): boolean {
  const parts = from.split('/')
  if (!RESTORE_ROOT.test(parts[0]) || parts.some((part) => part === '' || part === '..')) {
    return false
  }
  const target = join(accountHome, ...parts)
  const there = lstatOrNull(target)
  const here = lstatOrNull(trashed)
  // A link back cut short after its link: both names hold the same file.
  if (
    there &&
    here &&
    there.dev === here.dev &&
    there.ino === here.ino &&
    there.nlink >= 2n &&
    here.nlink >= 2n
  ) {
    unlinkSync(trashed)
    return true
  }
  if (there || !makeFolders(accountHome, parts.slice(0, -1))) {
    return false
  }
  if (!hasNoLinkBelowHome(accountHome, dirname(target)) || !isInsideHome(accountHome, target)) {
    return false
  }
  linkSync(trashed, target)
  unlinkSync(trashed)
  return true
}

function linkBeside(accountHome: string, trashed: string, from: string): boolean {
  const parts = from.split('/')
  if (!RESTORE_ROOT.test(parts[0]) || parts.some((part) => part === '' || part === '..')) {
    return false
  }
  const target = `${join(accountHome, ...parts)}.orca-leftover-${randomBytes(4).toString('hex')}`
  if (!hasNoLinkBelowHome(accountHome, dirname(target)) || !isInsideHome(accountHome, target)) {
    return false
  }
  linkSync(trashed, target)
  unlinkSync(trashed)
  return true
}

function* trashFiles(folder: string): Generator<string> {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) {
      yield* trashFiles(path)
    } else {
      yield path
    }
  }
}

/** Puts back whatever an earlier launch left in the trash (it stopped or crashed midway). */
export function putBackLeftovers(accountHome: string, tally: CopiesTally): void {
  const trash = trashFolder(accountHome, false)
  if (!trash) {
    return
  }
  try {
    for (const path of trashFiles(trash)) {
      try {
        const from = homePath(trash, path)
        // Its old place taken by a newer copy: linked beside it under a name the walk skips, so
        // both stay and no later launch retries it.
        if (linkBack(accountHome, path, from) || linkBeside(accountHome, path, from)) {
          tally.restored += 1
        } else {
          tally.error += 1
        }
      } catch (error) {
        tally[busyOnWindows(error) ? 'open' : 'error'] += 1
      }
    }
  } catch {
    // A trash folder that can't be listed: whatever is in it waits for a later launch.
    tally.error += 1
  }
}
