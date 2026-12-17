import { hashWorktreeId } from './terminal-history-id'
import { listWslHistoryRootsAsync, readTombstoneNames } from './terminal-history-paths'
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

export type LoadOwners = (options?: { catalogOnly: boolean }) => Promise<HistoryGcOwners>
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

// WSL tombstones can delete guest fish files outside the renamed history tree.
export async function canDrainWslHistory(scan: GcScan, root: string): Promise<boolean> {
  if (scan.refresh) {
    if (!(await readTombstoneNames(root))?.length) {
      return false
    }
    await scan.refresh()
  }
  return scan.liveWorktreeIds.size > 0
}

export async function resolveHistoryGcOwners(
  getOwners: LoadOwners,
  getWindowsPreview?: () => Promise<Set<string>>
): Promise<{ liveWorktreeIds: Set<string>; owners: SessionFolderGcOwners | LoadOwners | null }> {
  if (process.platform === 'win32' && getWindowsPreview) {
    // Pending guest deletions need the authoritative startup snapshot before any history walk.
    for (const root of await listWslHistoryRootsAsync()) {
      if ((await readTombstoneNames(root))?.length) {
        const snapshot = await getOwners()
        return {
          liveWorktreeIds: snapshot.liveWorktreeIds,
          owners: (options) =>
            options?.catalogOnly ? getOwners(options) : Promise.resolve(snapshot)
        }
      }
    }
    return { liveWorktreeIds: await getWindowsPreview(), owners: getOwners }
  }
  const { liveWorktreeIds, liveSessionIds, ...rest } = await getOwners()
  return { liveWorktreeIds, owners: liveSessionIds ? { ...rest, liveSessionIds } : null }
}

// A stopped distro can resume long after a different worktree has reclaimed its fish file.
export function createWslHistoryOwners(hashes: ReadonlySet<string>, load?: LoadOwners) {
  let live = hashes
  let pending: Promise<void> | undefined
  return {
    unknown: () => live.size === 0,
    protects: (name: string) => live.size === 0 || live.has(name.split('.')[0]),
    async refresh() {
      if (!load) {
        return
      }
      pending ??= load({ catalogOnly: true })
        .then(({ liveWorktreeIds }) => {
          live = new Set([...liveWorktreeIds].map(hashWorktreeId))
        })
        .catch(() => {
          live = new Set()
        })
        .finally(() => {
          pending = undefined
        })
      await pending
    }
  }
}

export type WslHistoryOwners = ReturnType<typeof createWslHistoryOwners>

export async function refreshedFishHashes(scan: GcScan): Promise<Set<string>> {
  await scan.refresh?.()
  return new Set([...scan.liveWorktreeIds].map(hashWorktreeId))
}
