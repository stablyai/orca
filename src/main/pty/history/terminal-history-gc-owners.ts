import { basename } from 'node:path'
import { deferUntilWslDistroRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import { hashWorktreeId } from './terminal-history-id'
import {
  historyRootForTombstone,
  listWslHistoryRootsAsync,
  readTombstoneNames
} from './terminal-history-paths'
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
  wslOwners?: WslHistoryOwners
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
        scan.wslOwners = createWslHistoryOwners(scan.liveWorktreeIds, owners)
        if (fresh.liveSessionIds) {
          install({ ...fresh, liveSessionIds: fresh.liveSessionIds })
        }
      }))
  } else {
    scan.wslOwners = createWslHistoryOwners(liveWorktreeIds)
    if (owners) {
      install(owners)
    }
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
          owners: async (options) => {
            if (options?.catalogOnly) {
              return getOwners(options)
            }
            if (snapshot.liveWorktreeIds.size === 0) {
              return snapshot
            }
            const active = await getWindowsPreview()
            return {
              ...snapshot,
              liveWorktreeIds: new Set([...snapshot.liveWorktreeIds, ...active])
            }
          }
        }
      }
    }
    return { liveWorktreeIds: await getWindowsPreview(), owners: getOwners }
  }
  const { liveWorktreeIds, liveSessionIds, ...rest } = await getOwners()
  return { liveWorktreeIds, owners: liveSessionIds ? { ...rest, liveSessionIds } : null }
}

// A stopped distro can resume long after a different worktree has reclaimed its fish file.
export function createWslHistoryOwners(worktrees: ReadonlySet<string>, load?: LoadOwners) {
  const initial = new Set([...worktrees].map(hashWorktreeId))
  let live = initial
  let pending: Promise<void> | undefined
  return {
    hashes: () => initial,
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
  return scan.wslOwners?.hashes() ?? new Set<string>()
}

// Associate wakeups with one admission. A later authoritative GC can supersede that wait.
type WslWait = { retryOnScan: boolean; cancel?: () => void }

export class WslHistoryWaits {
  private readonly pending = new Map<string, WslWait>()

  has(dir: string): boolean {
    return this.pending.has(dir)
  }

  hold(dir: string): void {
    this.pending.set(dir, { retryOnScan: true })
  }

  clear(root?: string): void {
    for (const [dir, wait] of this.pending) {
      if (!root || (wait.retryOnScan && historyRootForTombstone(dir) === root)) {
        wait.cancel?.()
        this.pending.delete(dir)
      }
    }
  }

  defer(
    distro: string,
    dir: string,
    admitted: WslHistoryOwners | undefined,
    current: () => WslHistoryOwners | undefined,
    finish: (owners?: WslHistoryOwners) => void
  ): void {
    const key = `history-tombstone:${dir}`
    const wait: WslWait = { retryOnScan: false }
    this.pending.set(dir, wait)
    const resume = async (): Promise<void> => {
      wait.retryOnScan = false
      const latest = current()
      const checked = admitted ?? latest
      await checked?.refresh()
      if (this.pending.get(dir) !== wait) {
        return
      }
      if (latest !== current() || checked?.unknown()) {
        wait.retryOnScan = true
        wait.cancel = deferUntilWslDistroRunning(distro, key, resume)
        return
      }
      if (checked?.protects(basename(dir)) || latest?.protects(basename(dir))) {
        this.hold(dir)
        return
      }
      this.pending.delete(dir)
      finish(checked)
    }
    wait.cancel = deferUntilWslDistroRunning(distro, key, resume)
  }
}
