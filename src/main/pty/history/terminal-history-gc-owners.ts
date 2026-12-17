import type {
  SessionFolderGcOwners,
  SessionFolderGcScan
} from './terminal-history-session-folder-gc'

export type HistoryGcOwners = {
  liveWorktreeIds: Set<string>
  localRepoPaths: ReadonlyMap<string, string>
  referencedSessionIds: SessionFolderGcOwners['referencedSessionIds']
  /** Null when the daemon inventory is unknown; session folders are then kept. */
  liveSessionIds?: ReadonlySet<string> | null
}

export type LoadOwners = () => Promise<HistoryGcOwners>
export type GcScan = {
  liveWorktreeIds: Set<string>
  sessionFolders: SessionFolderGcScan | null
  refresh?: () => Promise<void>
}

export function createHistoryGcScan(
  liveWorktreeIds: Set<string>,
  owners: SessionFolderGcOwners | LoadOwners | null,
  signal: AbortSignal
): GcScan {
  const scan: GcScan = { liveWorktreeIds, sessionFolders: null }
  function install(snapshot: SessionFolderGcOwners): void {
    scan.sessionFolders = {
      ...snapshot,
      liveWorktreeIds: scan.liveWorktreeIds,
      goneByWorktreeId: new Map(),
      candidates: []
    }
  }
  if (typeof owners === 'function') {
    let pending: Promise<void> | undefined
    scan.refresh = () =>
      (pending ??= owners().then((fresh) => {
        if (signal.aborted || fresh.liveWorktreeIds.size === 0) {
          scan.liveWorktreeIds = new Set()
          return
        }
        scan.liveWorktreeIds = new Set([...liveWorktreeIds, ...fresh.liveWorktreeIds])
        if (fresh.liveSessionIds) {
          install({ ...fresh, liveSessionIds: fresh.liveSessionIds })
        }
      }))
  } else if (owners) {
    install(owners)
  }
  return scan
}
