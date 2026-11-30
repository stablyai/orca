import { differentCheckoutAtPathError } from '../../shared/worktree/removal/removal'

/** The checkout root a removal record keeps; no device, which can change across boots. Birthtime only where the filesystem records one. */
export type RecordedCheckoutRoot = { ino: string; birthtimeNs?: string }

export type HostRootStats = { dev?: bigint; ino?: bigint; birthtimeNs?: bigint; ctimeNs?: bigint }

// 0 means no birthtime; libuv on Linux without statx reports ctime, which changes as children are deleted.
// Recording drops such a pair; a recorded value is real, so checks compare the current one as read.
function recordedBirthtimeNs(entry: HostRootStats): bigint | undefined {
  const ctimeStandIn = process.platform === 'linux' && entry.birthtimeNs === entry.ctimeNs
  return entry.birthtimeNs && !ctimeStandIn ? entry.birthtimeNs : undefined
}

export function toRecordedCheckoutRoot(entry: HostRootStats): RecordedCheckoutRoot | undefined {
  if (entry.ino === undefined) {
    return undefined
  }
  const birthtimeNs = recordedBirthtimeNs(entry)
  return { ino: String(entry.ino), ...(birthtimeNs ? { birthtimeNs: String(birthtimeNs) } : {}) }
}

/** Inode numbers get reused after a delete; birthtime tells a restored copy apart when both sides have it. */
export function isRecordedCheckoutRoot(
  entry: HostRootStats,
  recorded: RecordedCheckoutRoot
): boolean {
  if (entry.ino === undefined) {
    return true
  }
  const birthtimeNs = entry.birthtimeNs ? String(entry.birthtimeNs) : undefined
  return String(entry.ino) === recorded.ino && birthtimesAgree(birthtimeNs, recorded.birthtimeNs)
}

/** Check when a deletion pins its root; later passes compare against that pin. */
export function assertHostRootIsRecorded(
  entry: HostRootStats,
  recorded: RecordedCheckoutRoot | undefined,
  targetPath: string
): void {
  if (recorded && !isRecordedCheckoutRoot(entry, recorded)) {
    throw differentCheckoutAtPathError(targetPath)
  }
}

function birthtimesAgree<T extends string | bigint>(left?: T, right?: T): boolean {
  return !left || !right || left === right
}

export function sameHostRootBirthtime(a: HostRootStats, b: HostRootStats): boolean {
  return birthtimesAgree(recordedBirthtimeNs(a), recordedBirthtimeNs(b))
}
