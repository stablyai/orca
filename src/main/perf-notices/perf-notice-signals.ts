import { statfs } from 'node:fs/promises'
import { webContents } from 'electron'
import {
  isDiskAlmostFull,
  type PerfNoticeDisk,
  type PerfNoticeSignals
} from '../../shared/diagnostics/perf-notice-signals'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { splitWorktreeId } from '../../shared/worktree/id'
import { getBrowserPageIdleDiscard } from '../browser/guest-lifecycle/browser-page-idle-discard'
import { canReserveBrowserPageDiscard } from '../browser/guest-lifecycle/browser-page-memory'
import { canFreeBrowserClientPageGuest } from '../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { browserManager } from '../browser/guest-lifecycle/manager/browser-manager'
import { readBrowserGuestDiscardAdmission } from '../browser/guest-lifecycle/manager/registration/browser-guest-discard-protection'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings,
  workspaceRootMirrorsIntoWsl
} from '../ipc/worktrees/paths/worktree-logic'
import { getWorktreeMirrorDistroForRuntime } from '../workspaces/execution-host/project-runtime-git-options'
import {
  resolveLocalProjectRuntimesForRepos,
  type ProjectRuntimeResolutionStore
} from '../workspaces/execution-host/local-project-runtime-resolution'
import { wslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'

const DISK_READ_INTERVAL_MS = 10 * 60_000
const DISK_READ_DEADLINE_MS = 15_000
const ROOT_READ_DEADLINE_MS = 5_000
/** Calls a dead mount may hold at once; the rest of libuv's pool (4 by default) stays free. */
const MAX_STALLED_READS = 2

type PerfNoticeSignalStore = Omit<ProjectRuntimeResolutionStore, 'getSettings'> & {
  getSettings: () => Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces'> &
    ReturnType<NonNullable<ProjectRuntimeResolutionStore['getSettings']>>
  getRepos: () => Repo[]
  getAllWorktreeMetaForHost: (
    executionHostId: typeof LOCAL_EXECUTION_HOST_ID
  ) => Record<string, { archivedCheckout?: unknown }>
}

/** Roots whose call outlived its deadline and is still running, by comparison key. Scans skip them
 *  and what lies inside them, so a dead mount holds one libuv thread while other disks keep their readings. */
const stalledRoots = new Map<
  string,
  {
    includesPath: (normalizedPath: string) => boolean
    acceptReading: boolean
  }
>()
/** Almost-full readings that arrived after their deadline, kept until that root is read again. */
const lateFullDisks = new Map<string, { disk: PerfNoticeDisk; readAt: number }>()

type DiskTopology = { key: string; roots: Map<string, string> }
type DiskReading = { key: string; disk: PerfNoticeDisk }
type DiskRoot = { key: string; path: string }
type ScanProgress = {
  pending: DiskRoot[]
  deferred: Map<string, DiskRoot[]>
  next: number
  reordered: boolean
  first: DiskReading | null
}
let topology: DiskTopology | null = null

let disk: {
  topology: DiskTopology
  readAt: number
  settled: boolean
  progress: ScanProgress | null
  /** Shared by every caller, so a hung read gains no handlers per check. */
  bounded: Promise<DiskReading | null>
} | null = null

/** The folders whose disks hold local workspaces: where each project creates new ones (resolved as
 *  creation does), then each existing workspace itself, since one can be its own mounted volume.
 *  WSL roots are skipped: resolving or reading them can wake a distro. */
function localWorktreeRoots(store: PerfNoticeSignalStore): Map<string, string> {
  // Why: only rows whose files provably live here, matching what local cleanup owns.
  const repos = store.getRepos().filter((repo) => isRepoOnCatalogHost(repo) && !isFolderRepo(repo))
  if (repos.length === 0) {
    return new Map()
  }
  const settings = store.getSettings()
  // Why: one pass over projects for every repo, not one per repo.
  const runtimes =
    process.platform === 'win32' ? resolveLocalProjectRuntimesForRepos(store, repos) : null
  const roots = new Map<string, string>()
  const add = (path: string): void => {
    const key = normalizeRuntimePathForComparison(path)
    if (!roots.has(key) && !wslDistroForPath(path)) {
      roots.set(key, path)
    }
  }
  const checkoutByRepoId = new Map<string, string>()
  for (const repo of repos) {
    const mirrorDistro = runtimes
      ? getWorktreeMirrorDistroForRuntime(runtimes.get(repo.id))
      : undefined
    // Why: workspaces made before a switch to WSL stay on the Windows disk.
    checkoutByRepoId.set(repo.id, normalizeRuntimePathForComparison(repo.path))
    const pathSettings = getWorktreePathSettings(repo, settings, mirrorDistro)
    if (!workspaceRootMirrorsIntoWsl(repo.path, pathSettings)) {
      add(computeWorkspaceRoot(repo.path, pathSettings))
    }
  }
  // Why: this machine's rows only; remote hosts can reuse a repo id for their own paths.
  const metaById = store.getAllWorktreeMetaForHost(LOCAL_EXECUTION_HOST_ID)
  for (const [worktreeId, meta] of Object.entries(metaById)) {
    const parsed = splitWorktreeId(worktreeId)
    const checkout = parsed ? checkoutByRepoId.get(parsed.repoId) : undefined
    if (
      parsed &&
      checkout !== undefined &&
      !meta.archivedCheckout &&
      normalizeRuntimePathForComparison(parsed.worktreePath) !== checkout
    ) {
      add(parsed.worktreePath)
    }
  }
  return roots
}

async function statDisk(path: string): Promise<PerfNoticeDisk | null> {
  try {
    const stats = await statfs(path)
    return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize }
  } catch {
    // A root not created yet, or on an unplugged volume, has no workspaces to clean up.
    return null
  }
}

function commonDirectoryEnd(left: string, right: string): number {
  let end = 0
  for (let index = 0; index < left.length && left[index] === right[index]; index++) {
    if (left[index] === '/') {
      end = index + 1
    }
  }
  return end
}

function moveStalledNeighborsLast(progress: ScanProgress, stalledKey: string): void {
  const bySharedDirectory = new Map<number, DiskRoot[]>()
  for (let index = progress.next; index < progress.pending.length; index++) {
    const root = progress.pending[index]
    const end = commonDirectoryEnd(root.key, stalledKey)
    const group = bySharedDirectory.get(end) ?? []
    group.push(root)
    bySharedDirectory.set(end, group)
  }
  progress.pending = [...bySharedDirectory.keys()]
    .sort((a, b) => a - b)
    .flatMap((end) => bySharedDirectory.get(end)!)
  progress.next = 0
  progress.reordered = true
}

function stalledAncestor(key: string): string | undefined {
  for (const [stalledKey, probe] of stalledRoots) {
    if (probe.includesPath(key)) {
      return stalledKey
    }
  }
  return undefined
}

const STALLED = Symbol('stalled')

async function readFullestDisk(
  requested: DiskTopology,
  progress: ScanProgress
): Promise<{ reading: DiskReading | null; complete: boolean }> {
  if (stalledRoots.size >= MAX_STALLED_READS) {
    return { reading: progress.first, complete: false }
  }
  for (const [stalledKey, roots] of progress.deferred) {
    if (!stalledRoots.has(stalledKey)) {
      for (const root of roots) {
        progress.pending.push(root)
      }
      progress.deferred.delete(stalledKey)
    }
  }
  const firstStalled = stalledRoots.keys().next().value
  if (firstStalled && !progress.reordered) {
    moveStalledNeighborsLast(progress, firstStalled)
  }
  let finish: ((outcome: PerfNoticeDisk | null | typeof STALLED) => void) | undefined
  let expired = false
  const rootDeadline = setTimeout(() => finish?.(STALLED), ROOT_READ_DEADLINE_MS)
  const scanDeadline = setTimeout(() => {
    expired = true
    finish?.(STALLED)
  }, DISK_READ_DEADLINE_MS)
  try {
    while (progress.next < progress.pending.length) {
      if (expired || topology !== requested || stalledRoots.size >= MAX_STALLED_READS) {
        // Drop consumed slots before later slices append recovered descendants.
        if (progress.next * 2 >= progress.pending.length) {
          progress.pending = progress.pending.slice(progress.next)
          progress.next = 0
        }
        return { reading: progress.first, complete: false }
      }
      const root = progress.pending[progress.next++]
      const { path, key } = root
      const stalledKey = stalledRoots.size ? stalledAncestor(key) : undefined
      if (stalledKey) {
        const deferred = progress.deferred.get(stalledKey) ?? []
        deferred.push(root)
        progress.deferred.set(stalledKey, deferred)
        continue
      }
      const read = statDisk(path)
      const outcome = await new Promise<PerfNoticeDisk | null | typeof STALLED>((resolve) => {
        finish = resolve
        rootDeadline.refresh()
        void read.then(resolve)
      })
      finish = undefined
      if (outcome === STALLED) {
        const probe = {
          includesPath: createNormalizedPathInsideOrEqualMatcher(path),
          acceptReading: topology === requested
        }
        stalledRoots.set(key, probe)
        void read.then((late) => {
          stalledRoots.delete(key)
          if (probe.acceptReading && late && isDiskAlmostFull(late)) {
            lateFullDisks.set(key, { disk: late, readAt: Date.now() })
          } else {
            lateFullDisks.delete(key)
          }
        })
        // Reorder the unread suffix once, even if every root later stalls.
        if (!progress.reordered) {
          moveStalledNeighborsLast(progress, key)
        }
        continue
      }
      lateFullDisks.delete(key)
      if (outcome) {
        const reading = { key, disk: outcome }
        if (isDiskAlmostFull(outcome)) {
          return { reading, complete: true }
        }
        progress.first ??= reading
      }
    }
  } finally {
    clearTimeout(rootDeadline)
    clearTimeout(scanDeadline)
  }
  progress.pending = []
  progress.next = 0
  return { reading: progress.first, complete: progress.deferred.size === 0 }
}

/** Cached for 10 minutes per set of roots; one scan at a time, and callers share it until its
 *  result or its deadline. */
export function readPerfNoticeSignals(store: PerfNoticeSignalStore): Promise<PerfNoticeSignals> {
  const roots = localWorktreeRoots(store)
  const key = [...roots.values()].join('\0')
  if (!topology || topology.key !== key) {
    topology = { key, roots }
    for (const [rootKey, probe] of stalledRoots) {
      if (!roots.has(rootKey)) {
        probe.acceptReading = false
      }
    }
    for (const rootKey of lateFullDisks.keys()) {
      if (!roots.has(rootKey)) {
        lateFullDisks.delete(rootKey)
      }
    }
  }
  if (roots.size === 0) {
    return Promise.resolve({ disk: null })
  }
  const requested = topology
  const now = Date.now()
  let current = disk
  const stale = current?.topology !== requested
  const progress = stale ? null : current?.progress
  const resumable =
    progress &&
    (progress.next < progress.pending.length ||
      [...progress.deferred.keys()].some((stalledKey) => !stalledRoots.has(stalledKey)))
  const refreshDue = !current || now - current.readAt >= DISK_READ_INTERVAL_MS
  // Deferred roots can stay blocked indefinitely, so the other disks still need refreshes.
  const due = stalledRoots.size < MAX_STALLED_READS && (resumable || refreshDue)
  if (!current || (current.settled && (stale || due))) {
    const scanProgress = (resumable && progress) || {
      pending: Array.from(roots, ([key, path]) => ({ key, path })),
      deferred: new Map(),
      next: 0,
      reordered: false,
      first: null
    }
    const scan = readFullestDisk(requested, scanProgress)
    const read = {
      topology: requested,
      readAt: now,
      settled: false,
      progress: scanProgress,
      bounded: scan.then(({ reading }) => reading)
    }
    void scan.then(({ reading, complete }) => {
      // Keep the cursor when the scan reaches its deadline or both stalled slots are occupied.
      disk =
        topology === requested
          ? { ...read, settled: true, readAt: Date.now(), progress: complete ? null : scanProgress }
          : null
    })
    current = disk = read
  }
  // Why: a read under way for roots the user has since changed says nothing about the new ones.
  if (current.topology !== requested) {
    return Promise.resolve({ disk: null })
  }
  return current.bounded.then((value) => {
    if (topology !== requested) {
      return { disk: null }
    }
    const full = value && isDiskAlmostFull(value.disk) ? value : lateFullDisk(requested.roots)
    if (!full) {
      return { disk: value?.disk ?? null }
    }
    // A workspace can disappear during the await without another renderer requesting a scan.
    const activeRoots = localWorktreeRoots(store)
    return {
      disk: activeRoots.has(full.key) ? full.disk : (lateFullDisk(activeRoots)?.disk ?? null)
    }
  })
}

function lateFullDisk(roots: Map<string, string>): DiskReading | null {
  const now = Date.now()
  for (const [key, late] of lateFullDisks) {
    if (roots.has(key) && now - late.readAt < DISK_READ_INTERVAL_MS) {
      return { key, disk: late.disk }
    }
    lateFullDisks.delete(key)
  }
  return null
}

/** Mirrors the discard IPC's admission, so the notice never counts a tab Memory Saver would keep. */
function canMemorySaverFree(pageId: string): boolean {
  if (browserManager.isGuestMemoryProtected(pageId)) {
    return false
  }
  const guestId = browserManager.getGuestWebContentsId(pageId)
  const guest = guestId === null ? undefined : webContents.fromId(guestId)
  return (
    !!guest &&
    readBrowserGuestDiscardAdmission(guest, true).protection === 'discardable' &&
    (canReserveBrowserPageDiscard(pageId, guest) || canFreeBrowserClientPageGuest(pageId, guest))
  )
}

/** Asked only when the hidden-tabs notice could show, so idle reads never touch browser state. */
export function countHiddenBrowserPages(hiddenForMs: number): number {
  return Number.isFinite(hiddenForMs) && hiddenForMs > 0
    ? getBrowserPageIdleDiscard().countHiddenLoadedPages(hiddenForMs, canMemorySaverFree)
    : 0
}
