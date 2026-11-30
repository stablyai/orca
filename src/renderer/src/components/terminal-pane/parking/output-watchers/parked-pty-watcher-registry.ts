type ParkedWatcherEntry = { dispose: () => void; worktreeId: string; pending: () => boolean }

// Why: one watcher per PTY — a stale watcher from a previous park cycle would double-fire bell/completion for the same bytes.
const watchersByPtyId = new Map<string, ParkedWatcherEntry>()

export function disposeParkedPtyWatcher(ptyId: string): void {
  watchersByPtyId.get(ptyId)?.dispose()
}

export function registerParkedPtyWatcher(ptyId: string, entry: ParkedWatcherEntry): void {
  watchersByPtyId.set(ptyId, entry)
}

/** A disposed watcher leaves only if a newer one hasn't already taken its PTY. */
export function releaseParkedPtyWatcher(ptyId: string, dispose: () => void): void {
  if (watchersByPtyId.get(ptyId)?.dispose === dispose) {
    watchersByPtyId.delete(ptyId)
  }
}

/** A bell or completion still inside its grace wait; disposing the watcher now would drop that notification. */
export function hasPendingParkedTerminalNotification(worktreeId: string): boolean {
  for (const entry of watchersByPtyId.values()) {
    if (entry.worktreeId === worktreeId && entry.pending()) {
      return true
    }
  }
  return false
}
