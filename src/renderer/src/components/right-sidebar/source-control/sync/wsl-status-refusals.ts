import { wslNotRunningRefusalDistro } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'

/**
 * Which stopped WSL distro refused each worktree's last status read, so a distro's running signal
 * re-reads only the worktrees it refused, not every local one (STA-25107).
 */
type WorktreeReads = {
  path: string
  reads: number
  refused: string | null
  // A running signal that lands while main is still answering would otherwise be missed.
  ranDuringRead: Set<string | null>
}

const worktrees = new Map<string, WorktreeReads>()
const ranListeners = new Map<string, Set<() => void>>()

function settle(worktreeId: string, entry: WorktreeReads, error: unknown): void {
  entry.reads -= 1
  // An aborted read got no answer: what last refused this worktree still stands.
  if (!(error instanceof Error && error.name === 'AbortError')) {
    entry.refused = wslNotRunningRefusalDistro(error)
  }
  const ran =
    entry.refused !== null &&
    (entry.ranDuringRead.has(entry.refused) || entry.ranDuringRead.has(null))
  if (entry.reads === 0) {
    entry.ranDuringRead = new Set()
    if (entry.refused === null) {
      // Only refused worktrees stay tracked, so the map is bounded by what is waiting on WSL.
      worktrees.delete(worktreeId)
    }
  }
  if (ran) {
    ranListeners.get(worktreeId)?.forEach((listener) => listener())
  }
}

/** Runs one status read for `worktreeId`, noting whether a stopped WSL distro refused it. */
export async function trackWslStatusRead<T>(
  worktreeId: string,
  worktreePath: string,
  read: () => Promise<T>
): Promise<T> {
  const entry = worktrees.get(worktreeId) ?? {
    path: worktreePath,
    reads: 0,
    refused: null,
    ranDuringRead: new Set()
  }
  entry.path = worktreePath
  entry.reads += 1
  worktrees.set(worktreeId, entry)
  try {
    const result = await read()
    settle(worktreeId, entry, null)
    return result
  } catch (error) {
    settle(worktreeId, entry, error)
    throw error
  }
}

/** A status read noted per worktree, so a distro's start re-reads only the statuses it refused. */
export function getRuntimeGitStatusNotingWslRefusal(
  ...args: Parameters<typeof getRuntimeGitStatus>
): ReturnType<typeof getRuntimeGitStatus> {
  const { worktreeId, worktreePath } = args[0]
  return worktreeId
    ? trackWslStatusRead(worktreeId, worktreePath, () => getRuntimeGitStatus(...args))
    : getRuntimeGitStatus(...args)
}

/**
 * Whether a running signal for `distro` (null: the sender named none) should re-read this
 * worktree's status now. A signal during a read is held until that read settles.
 */
export function hearWslDistroRunning(
  worktreeId: string,
  worktreePath: string | null,
  distro: string | null
): boolean {
  const entry = worktrees.get(worktreeId)
  if (entry && entry.reads > 0) {
    entry.ranDuringRead.add(distro)
    return false
  }
  if (distro !== null) {
    return entry?.refused === distro
  }
  // An older main names no distro: keep its re-read, but only where WSL could have refused.
  return entry !== undefined || (worktreePath !== null && isWslUncPath(worktreePath))
}

/** Hears when a read's refusing distro ran while that read was in flight; returns a stop. */
export function onWslStatusRanDuringRead(worktreeId: string, listener: () => void): () => void {
  const listeners = ranListeners.get(worktreeId) ?? new Set()
  listeners.add(listener)
  ranListeners.set(worktreeId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && ranListeners.get(worktreeId) === listeners) {
      ranListeners.delete(worktreeId)
    }
  }
}

/** For tests: forget every tracked read. */
export function resetWslStatusRefusalsForTests(): void {
  worktrees.clear()
  ranListeners.clear()
}
