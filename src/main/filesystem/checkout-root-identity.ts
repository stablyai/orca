import { statfs } from 'node:fs/promises'
import { differentCheckoutAtPathError } from '../../shared/worktree/removal/removal'

const OVERLAYFS_SUPER_MAGIC = 0x794c7630

/** The checkout root a removal record keeps; no device, which can change across boots. Birthtime only where the filesystem records one. */
export type RecordedCheckoutRoot = { ino: string; birthtimeNs?: string; birthtimeMayBeCtime?: true }

export type HostRootStats = { dev?: bigint; ino?: bigint; birthtimeNs?: bigint; ctimeNs?: bigint }

type Birthtime = { ns: string; mayBeCtime: boolean }

// 0 means none. libuv on Linux without statx reports ctime, which moves as children are deleted; an equal pair may also be a real birth within one tick.
function birthtimeOf(entry: HostRootStats): Birthtime | undefined {
  if (!entry.birthtimeNs) {
    return undefined
  }
  const mayBeCtime = process.platform === 'linux' && entry.birthtimeNs === entry.ctimeNs
  return { ns: String(entry.birthtimeNs), mayBeCtime }
}

// Two possible ctime stand-ins say nothing; a real birthtime on either side decides.
function birthtimesMatch(left?: Birthtime, right?: Birthtime): boolean {
  return !left || !right || (left.mayBeCtime && right.mayBeCtime) || left.ns === right.ns
}

export function toRecordedCheckoutRoot(entry: HostRootStats): RecordedCheckoutRoot | undefined {
  if (entry.ino === undefined) {
    return undefined
  }
  const birthtime = birthtimeOf(entry)
  return {
    ino: String(entry.ino),
    ...(birthtime ? { birthtimeNs: birthtime.ns } : {}),
    ...(birthtime?.mayBeCtime ? { birthtimeMayBeCtime: true } : {})
  }
}

// Overlay copy-up gives the same directory a new birthtime under the same inode; asked only after a mismatch.
async function hasUnstableBirthtime(path: string): Promise<boolean> {
  if (process.platform !== 'linux') {
    return false
  }
  try {
    return (await statfs(path)).type === OVERLAYFS_SUPER_MAGIC
  } catch {
    return false
  }
}

/** Inode numbers get reused after a delete; birthtime tells a restored copy apart where it is real. */
export async function isRecordedCheckoutRoot(
  path: string,
  entry: HostRootStats,
  recorded: RecordedCheckoutRoot
): Promise<boolean> {
  if (entry.ino === undefined) {
    return true
  }
  const recordedBirthtime = recorded.birthtimeNs
    ? { ns: recorded.birthtimeNs, mayBeCtime: recorded.birthtimeMayBeCtime === true }
    : undefined
  return (
    String(entry.ino) === recorded.ino &&
    (birthtimesMatch(birthtimeOf(entry), recordedBirthtime) || (await hasUnstableBirthtime(path)))
  )
}

/** Within one deletion: the root read when it started (or its `dev:ino` key), birthtime included where stable. */
export async function isPinnedHostRoot(
  path: string,
  entry: HostRootStats,
  pinned: HostRootStats | string | undefined
): Promise<boolean> {
  const pinnedKey =
    typeof pinned === 'string'
      ? pinned
      : pinned?.ino !== undefined
        ? `${pinned.dev}:${pinned.ino}`
        : undefined
  if (!pinnedKey || entry.ino === undefined) {
    return true
  }
  if (`${entry.dev}:${entry.ino}` !== pinnedKey) {
    return false
  }
  return (
    typeof pinned !== 'object' ||
    birthtimesMatch(birthtimeOf(entry), birthtimeOf(pinned)) ||
    hasUnstableBirthtime(path)
  )
}

/** Check when a deletion pins its root; later passes compare against that pin. */
export async function assertHostRootIsRecorded(
  path: string,
  entry: HostRootStats,
  recorded: RecordedCheckoutRoot | undefined
): Promise<void> {
  if (recorded && !(await isRecordedCheckoutRoot(path, entry, recorded))) {
    throw differentCheckoutAtPathError(path)
  }
}
