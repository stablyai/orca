import { differentCheckoutAtPathError } from '../../shared/worktree/removal/removal'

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

/** Inode numbers get reused after a delete; birthtime tells a restored copy apart where it is real. */
export function isRecordedCheckoutRoot(
  entry: HostRootStats,
  recorded: RecordedCheckoutRoot
): boolean {
  if (entry.ino === undefined) {
    return true
  }
  const recordedBirthtime = recorded.birthtimeNs
    ? { ns: recorded.birthtimeNs, mayBeCtime: recorded.birthtimeMayBeCtime === true }
    : undefined
  return (
    String(entry.ino) === recorded.ino && birthtimesMatch(birthtimeOf(entry), recordedBirthtime)
  )
}

/** Within one deletion: the root read when it started (or its `dev:ino` key), birthtime included. */
export function isPinnedHostRoot(
  entry: HostRootStats,
  pinned: HostRootStats | string | undefined
): boolean {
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
  return typeof pinned !== 'object' || birthtimesMatch(birthtimeOf(entry), birthtimeOf(pinned))
}

/** Check when a deletion pins its root; later passes compare against that pin. */
export function assertHostRootIsRecorded(
  path: string,
  entry: HostRootStats,
  recorded: RecordedCheckoutRoot | undefined
): void {
  if (recorded && !isRecordedCheckoutRoot(entry, recorded)) {
    throw differentCheckoutAtPathError(path)
  }
}
