import { wslNotRunningRefusalDistro } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'

// Per worktree, the stopped WSL distro that refused its last status read (STA-25107).
type WorktreeReads = {
  reads: number
  refused: string | null
  // Signals that landed while main was still answering, which a refusal of that distro replays.
  ranDuringRead: Set<string | null>
  // A signal for this worktree's own distro landed mid-read: replay it unless the read answers.
  replayUnlessAnswered: boolean
}

const worktrees = new Map<string, WorktreeReads>()
const ranListeners = new Map<string, Set<() => void>>()

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function settle(worktreeId: string, entry: WorktreeReads, error: unknown): void {
  entry.reads -= 1
  // An aborted read got no answer: what last refused this worktree still stands.
  if (!isAbort(error)) {
    entry.refused = wslNotRunningRefusalDistro(error)
  }
  const replay =
    error !== null &&
    (entry.replayUnlessAnswered ||
      (entry.refused !== null &&
        (entry.ranDuringRead.has(entry.refused) || entry.ranDuringRead.has(null))))
  const listeners = ranListeners.get(worktreeId)
  if (entry.reads === 0) {
    entry.ranDuringRead = new Set()
    entry.replayUnlessAnswered = false
    // Only refused worktrees a local observer still watches stay tracked; nothing else re-reads.
    if (entry.refused === null || !listeners) {
      worktrees.delete(worktreeId)
    }
  }
  if (replay) {
    listeners?.forEach((listener) => listener())
  }
}

/** Runs one status read for `worktreeId`, noting whether a stopped WSL distro refused it. */
export async function trackWslStatusRead<T>(
  worktreeId: string,
  read: () => Promise<T>
): Promise<T> {
  const entry = worktrees.get(worktreeId) ?? {
    reads: 0,
    refused: null,
    ranDuringRead: new Set(),
    replayUnlessAnswered: false
  }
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
  const { worktreeId } = args[0]
  return worktreeId
    ? trackWslStatusRead(worktreeId, () => getRuntimeGitStatus(...args))
    : getRuntimeGitStatus(...args)
}

/** Whether `distro`'s running signal (null: unnamed) re-reads this status now; mid-read it waits. */
export function hearWslDistroRunning(
  worktreeId: string,
  worktreePath: string | null,
  distro: string | null
): boolean {
  const entry = worktrees.get(worktreeId)
  const pathDistro = worktreePath
    ? (parseWslUncPath(worktreePath)?.distro.toLowerCase() ?? null)
    : null
  if (entry && entry.reads > 0) {
    entry.ranDuringRead.add(distro)
    const ownDistro = distro === null ? pathDistro !== null : distro === pathDistro
    entry.replayUnlessAnswered ||= ownDistro || (entry.refused !== null && distro === entry.refused)
    return false
  }
  if (distro !== null) {
    return entry?.refused === distro
  }
  // An older main names no distro: keep its re-read, but only where WSL could have refused.
  return entry !== undefined || pathDistro !== null
}

/** Watches one worktree's status for WSL refusals; hears a mid-read signal's replay. Returns a stop. */
export function onWslStatusRanDuringRead(worktreeId: string, listener: () => void): () => void {
  const listeners = ranListeners.get(worktreeId) ?? new Set()
  listeners.add(listener)
  ranListeners.set(worktreeId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && ranListeners.get(worktreeId) === listeners) {
      ranListeners.delete(worktreeId)
      // Removed or no longer observed: its refusal has no one left to re-read.
      if (!worktrees.get(worktreeId)?.reads) {
        worktrees.delete(worktreeId)
      }
    }
  }
}

/** For tests: how many worktrees hold a refusal record. */
export function trackedWslStatusRefusalCountForTests(): number {
  return worktrees.size
}

/** For tests: forget every tracked read. */
export function resetWslStatusRefusalsForTests(): void {
  worktrees.clear()
  ranListeners.clear()
}
