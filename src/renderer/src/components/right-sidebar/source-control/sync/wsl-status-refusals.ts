import { wslNotRunningRefusalDistro } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitBranchCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
import { isBackendUnavailableError } from '@/runtime/hosts/wsl/wsl-distro-running-signal'

// Per worktree, the stopped WSL distro that refused its last read of one kind (STA-25107).
type WorktreeReads = {
  // The distro this worktree lives on, if a `\\wsl.localhost` path; a signal for it mid-read matters.
  pathDistro: string | null
  reads: number
  refused: string | null
  // A WSL read failed with backend_unavailable before answering; re-ask once the new backend is ready.
  awaitingBackendReady: boolean
  // Signals that landed while main was still answering, which a refusal of that distro replays.
  ranDuringRead: Set<string | null>
  // A signal for this worktree's own distro landed mid-read: replay it unless the read answers.
  replayUnlessAnswered: boolean
}

export type WslReadRefusals = {
  /** Runs one read for `worktreeId`, noting whether a stopped WSL distro refused it. */
  track: <T>(worktreeId: string, worktreePath: string, read: () => Promise<T>) => Promise<T>
  /** Whether `distro`'s running signal (or `null` on backend restart) re-reads this worktree now; mid-read it waits. */
  hear: (worktreeId: string, distro: string | null) => boolean
  /** Watches one worktree for refusals; hears a mid-read signal's replay. Returns a stop. */
  watch: (worktreeId: string, listener: (fromRestart: boolean) => void) => () => void
  trackedCountForTests: () => number
  resetForTests: () => void
}

function isNoAnswer(error: unknown): boolean {
  return (error instanceof Error && error.name === 'AbortError') || isBackendUnavailableError(error)
}

/** One tracker per read kind, so one kind answering never clears another kind's refusal. */
export function createWslReadRefusals(): WslReadRefusals {
  const worktrees = new Map<string, WorktreeReads>()
  const ranListeners = new Map<string, Set<(fromRestart: boolean) => void>>()

  function settle(worktreeId: string, entry: WorktreeReads, error: unknown): void {
    entry.reads -= 1
    // An aborted read or backend restart got no answer: what last refused this worktree still stands.
    if (isBackendUnavailableError(error)) {
      entry.awaitingBackendReady ||= entry.pathDistro !== null
    } else if (!isNoAnswer(error)) {
      entry.refused = wslNotRunningRefusalDistro(error)
      entry.awaitingBackendReady = false
    }
    const ranForRefusal =
      entry.replayUnlessAnswered ||
      (entry.refused !== null && entry.ranDuringRead.has(entry.refused))
    const ranForRestart =
      entry.reads === 0 &&
      entry.ranDuringRead.has(null) &&
      (entry.refused !== null || entry.awaitingBackendReady)
    const listeners = ranListeners.get(worktreeId)
    if (entry.reads === 0) {
      entry.ranDuringRead = new Set()
      entry.replayUnlessAnswered = false
      // Only refused worktrees (or WSL reads lost to backend restart) an observer watches stay tracked.
      if ((entry.refused === null && !entry.awaitingBackendReady) || !listeners) {
        worktrees.delete(worktreeId)
      }
    }
    if (error !== null && (ranForRefusal || ranForRestart)) {
      listeners?.forEach((listener) => listener(ranForRestart && !ranForRefusal))
    }
  }

  return {
    track: async (worktreeId, worktreePath, read) => {
      const entry = worktrees.get(worktreeId) ?? {
        pathDistro: null,
        reads: 0,
        refused: null,
        awaitingBackendReady: false,
        ranDuringRead: new Set(),
        replayUnlessAnswered: false
      }
      entry.pathDistro = parseWslUncPath(worktreePath)?.distro.toLowerCase() ?? null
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
    },
    hear: (worktreeId, distro) => {
      const entry = worktrees.get(worktreeId)
      if (entry && entry.reads > 0) {
        entry.ranDuringRead.add(distro)
        if (distro !== null) {
          entry.replayUnlessAnswered ||= distro === entry.pathDistro || distro === entry.refused
        }
        return false
      }
      return distro === null
        ? !!(entry?.refused || entry?.awaitingBackendReady)
        : entry?.refused === distro
    },
    watch: (worktreeId, listener) => {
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
    },
    trackedCountForTests: () => worktrees.size,
    resetForTests: () => {
      worktrees.clear()
      ranListeners.clear()
    }
  }
}

export const wslStatusRefusals = createWslReadRefusals()
export const wslBranchCompareRefusals = createWslReadRefusals()

// Only main's own gate refuses a local read, and only main's running signal reaches this window.
function tracksLocally(context: { target: { kind: string }; worktreeId?: string | null }): boolean {
  return !!context.worktreeId && context.target.kind === 'local'
}

/** A status read noted per worktree, so a distro's start re-reads only the statuses it refused. */
export function getRuntimeGitStatusNotingWslRefusal(
  ...args: Parameters<typeof getRuntimeGitStatus>
): ReturnType<typeof getRuntimeGitStatus> {
  const { worktreeId, worktreePath } = args[0]
  return worktreeId && tracksLocally(args[0])
    ? wslStatusRefusals.track(worktreeId, worktreePath, () => getRuntimeGitStatus(...args))
    : getRuntimeGitStatus(...args)
}

/** A branch compare noted per worktree, so a distro's start re-reads only the compares it refused. */
export function getRuntimeGitBranchCompareNotingWslRefusal(
  ...args: Parameters<typeof getRuntimeGitBranchCompare>
): ReturnType<typeof getRuntimeGitBranchCompare> {
  const { worktreeId, worktreePath } = args[0]
  return worktreeId && tracksLocally(args[0])
    ? wslBranchCompareRefusals.track(worktreeId, worktreePath, () =>
        getRuntimeGitBranchCompare(...args)
      )
    : getRuntimeGitBranchCompare(...args)
}
