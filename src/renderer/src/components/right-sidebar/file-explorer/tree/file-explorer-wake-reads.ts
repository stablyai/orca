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

/** Registers a user act's read; call the returned settle exactly when it ends (idempotent). */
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

/**
 * What a background read of `dirPath` must wait for in this tree, or null to read now: the user
 * act's own read of that folder (its result stands), or of the root (read once it listed).
 */
export function fileExplorerWakeReadToAwait(
  tracker: FileExplorerDirLoadTracker,
  dirPath: string,
  rootPath: string | null
): Promise<FileExplorerWakeReadOutcome | 'read'> | null {
  const own = pendingFileExplorerWakeRead(tracker, dirPath)
  if (own) {
    return own
  }
  const root =
    rootPath && rootPath !== dirPath ? pendingFileExplorerWakeRead(tracker, rootPath) : null
  if (!root) {
    return null
  }
  const session = tracker.getSession()
  // The root listed, so the distro runs: this folder's read can no longer be refused for it.
  return root.then((outcome) =>
    outcome === 'listed' && tracker.isSessionCurrent(session) ? 'read' : 'superseded'
  )
}

/** The WSL distro a user act's read of `dirPath` is waiting on (possibly starting it), else null. */
export function fileExplorerStartingWslDistro(dirPath: string | null): string | null {
  if (!dirPath || !currentWakeRead(dirPath)) {
    return null
  }
  return parseWslUncPath(dirPath)?.distro ?? null
}
