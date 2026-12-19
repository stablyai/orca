import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type {
  FileExplorerDirLoadToken,
  FileExplorerDirLoadTracker
} from './file-explorer-dir-load-tracker'

export type FileExplorerWakeReadOutcome = 'listed' | 'failed' | 'superseded'

type WakeRead = {
  tracker: FileExplorerDirLoadTracker
  token: FileExplorerDirLoadToken
  outcome: Promise<FileExplorerWakeReadOutcome>
}

// Why: a user act's read (a switch, Retry) may be starting a stopped WSL distro. A background read
// of the same folder meanwhile is refused for that stopped distro and, being newer, would replace
// the listing with "not running" while the boot it cannot see goes on. Keyed by path; entries live
// only while their read is in flight.
const wakeReadsByPath = new Map<string, Set<WakeRead>>()

/** Bound on how long a background read waits for a user act's read before reading anyway. */
export const FILE_EXPLORER_WAKE_WAIT_MS = 20_000
/** A root listed this recently needs no relist when a distro-running signal arrives. */
export const FILE_EXPLORER_ROOT_FRESH_MS = 5_000

const rootListedAt = new Map<string, number>()
const MAX_ROOT_LISTINGS = 64

/**
 * Registers a user act's read; call the returned settle exactly when it ends (idempotent). Only a
 * WSL root's reads are ever waited on (see fileExplorerWakeReadToAwait).
 */
export function trackFileExplorerWakeRead(
  tracker: FileExplorerDirLoadTracker,
  dirPath: string,
  token: FileExplorerDirLoadToken
): (outcome: FileExplorerWakeReadOutcome) => void {
  let resolveOutcome!: (outcome: FileExplorerWakeReadOutcome) => void
  const read: WakeRead = {
    tracker,
    token,
    outcome: new Promise((resolve) => (resolveOutcome = resolve))
  }
  const reads = wakeReadsByPath.get(dirPath) ?? new Set<WakeRead>()
  reads.add(read)
  wakeReadsByPath.set(dirPath, reads)
  let settled = false
  return (outcome) => {
    if (settled) {
      return
    }
    settled = true
    reads.delete(read)
    if (reads.size === 0 && wakeReadsByPath.get(dirPath) === reads) {
      wakeReadsByPath.delete(dirPath)
    }
    resolveOutcome(outcome)
  }
}

function currentWakeRead(
  dirPath: string,
  tracker?: FileExplorerDirLoadTracker
): WakeRead | undefined {
  for (const read of wakeReadsByPath.get(dirPath) ?? []) {
    if ((!tracker || read.tracker === tracker) && read.tracker.isCurrent(read.token)) {
      return read
    }
  }
  return undefined
}

/** The outcome of this tree's in-flight user-act read of `dirPath`, for a background read to await. */
export function pendingFileExplorerWakeRead(
  tracker: FileExplorerDirLoadTracker,
  dirPath: string
): Promise<FileExplorerWakeReadOutcome> | null {
  return currentWakeRead(dirPath, tracker)?.outcome ?? null
}

function abandonWakeRead(dirPath: string, read: WakeRead): void {
  const reads = wakeReadsByPath.get(dirPath)
  reads?.delete(read)
  if (reads?.size === 0) {
    wakeReadsByPath.delete(dirPath)
  }
}

/**
 * What a background read of `dirPath` must wait for in this tree, or null to read now. Only a WSL
 * root waits: on the user act's read of that folder or of the root, for at most
 * FILE_EXPLORER_WAKE_WAIT_MS. 'read' then means read afresh (the distro runs, or the wait ran out
 * and the read shows its own outcome with Retry); a request made during the wake read never takes
 * that read's listing, which may predate it.
 */
export function fileExplorerWakeReadToAwait(
  tracker: FileExplorerDirLoadTracker,
  dirPath: string,
  rootPath: string | null
): Promise<'read' | 'failed' | 'superseded'> | null {
  if (!parseWslUncPath(rootPath ?? dirPath)) {
    return null
  }
  const waitPath = currentWakeRead(dirPath, tracker)
    ? dirPath
    : rootPath && rootPath !== dirPath && currentWakeRead(rootPath, tracker)
      ? rootPath
      : null
  const read = waitPath ? currentWakeRead(waitPath, tracker) : undefined
  if (!waitPath || !read) {
    return null
  }
  const session = tracker.getSession()
  let timeout: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<'timed-out'>((resolve) => {
    timeout = setTimeout(() => resolve('timed-out'), FILE_EXPLORER_WAKE_WAIT_MS)
  })
  return Promise.race([read.outcome, timedOut]).then((outcome) => {
    clearTimeout(timeout)
    if (outcome === 'timed-out') {
      // Stop holding later reads on a boot that has not answered; this one reads now, unless its
      // workspace is gone — then it must not start a read in the next workspace's session.
      abandonWakeRead(waitPath, read)
      return tracker.isSessionCurrent(session) ? 'read' : 'superseded'
    }
    if (outcome === 'failed') {
      return 'failed'
    }
    return outcome === 'listed' && tracker.isSessionCurrent(session) ? 'read' : 'superseded'
  })
}

/** A root listing just landed: a distro-running signal right after it needs no relist. */
export function noteFileExplorerRootListed(rootPath: string): void {
  rootListedAt.delete(rootPath)
  rootListedAt.set(rootPath, Date.now())
  if (rootListedAt.size > MAX_ROOT_LISTINGS) {
    const oldest = rootListedAt.keys().next().value
    if (oldest !== undefined) {
      rootListedAt.delete(oldest)
    }
  }
}

/** Whether a relist on a distro-running signal would only redo work: a read of the root is in
 * flight as a user act, or the root listed moments ago (e.g. Retry's read). */
export function isFileExplorerRootFreshOrWaking(rootPath: string): boolean {
  const listedAt = rootListedAt.get(rootPath)
  return (
    currentWakeRead(rootPath) !== undefined ||
    (listedAt !== undefined && Date.now() - listedAt < FILE_EXPLORER_ROOT_FRESH_MS)
  )
}

/** The WSL distro a user act's read of `dirPath` is waiting on (possibly starting it), else null. */
export function fileExplorerStartingWslDistro(dirPath: string | null): string | null {
  if (!dirPath || !currentWakeRead(dirPath)) {
    return null
  }
  return parseWslUncPath(dirPath)?.distro ?? null
}
