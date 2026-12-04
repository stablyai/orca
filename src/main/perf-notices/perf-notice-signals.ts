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
const stalledRoots = new Map<string, { root: string; acceptReading: boolean }>()
/** Almost-full readings that arrived after their deadline, kept until that root is read again. */
const lateFullDisks = new Map<string, { disk: PerfNoticeDisk; readAt: number }>()

type DiskTopology = { key: string; roots: Map<string, string> }
let topology: DiskTopology | null = null

let disk: {
  topology: DiskTopology
  readAt: number
  settled: boolean
  /** Shared by every caller, so a hung read gains no handlers per check. */
  bounded: Promise<PerfNoticeDisk | null>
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

/** The first two folders of a comparison key, a rough guess at which mount holds it. */
function mountGuess(key: string): string {
  return key.split('/').filter(Boolean).slice(0, 2).join('/')
}

/** Roots outside every stalled root, those near a stalled root (same first two folders) last. */
function readableRoots(roots: Map<string, string>): { root: string; key: string }[] {
  const stalled = [...stalledRoots.values()].map(({ root }) => root)
  // Why: looking up a path inside a hung folder hangs on that folder too.
  const insideStalled = stalled.map(createNormalizedPathInsideOrEqualMatcher)
  const nearStalled = new Set(
    stalled.map((root) => mountGuess(normalizeRuntimePathForComparison(root)))
  )
  const far: { root: string; key: string }[] = []
  const near: { root: string; key: string }[] = []
  for (const [key, root] of roots) {
    if (insideStalled.some((inside) => inside(key))) {
      continue
    }
    if (nearStalled.has(mountGuess(key))) {
      near.push({ root, key })
    } else {
      far.push({ root, key })
    }
  }
  return [...far, ...near]
}

const STALLED = Symbol('stalled')

/** One root at a time, far roots first; a root past its deadline keeps running alone while the
 *  scan moves on, so every scan ends. */
async function readFullestDisk(
  requested: DiskTopology
): Promise<{ reading: PerfNoticeDisk | null; complete: boolean }> {
  const { roots } = requested
  let current: {
    startedAt: number
    finish: (outcome: PerfNoticeDisk | null | typeof STALLED) => void
  } | null = null
  // Why: one timer per scan, not one per root; it frees the scan from a read past its deadline.
  const watchdog = setInterval(() => {
    if (current && Date.now() - current.startedAt >= ROOT_READ_DEADLINE_MS) {
      current.finish(STALLED)
    }
  }, 1_000)
  const visited = new Set<string>()
  let first: PerfNoticeDisk | null = null
  try {
    let queue = readableRoots(roots)
    for (let next = 0; next < queue.length; next++) {
      const { root, key } = queue[next]
      if (topology !== requested || stalledRoots.size >= MAX_STALLED_READS) {
        return { reading: first, complete: false }
      }
      visited.add(key)
      const read = statDisk(root)
      const outcome = await new Promise<PerfNoticeDisk | null | typeof STALLED>((finish) => {
        current = { startedAt: Date.now(), finish }
        void read.then(finish)
      })
      current = null
      if (outcome === STALLED) {
        const probe = { root, acceptReading: topology === requested }
        stalledRoots.set(key, probe)
        void read.then((late) => {
          stalledRoots.delete(key)
          if (probe.acceptReading && late && isDiskAlmostFull(late)) {
            lateFullDisks.set(key, { disk: late, readAt: Date.now() })
          } else {
            lateFullDisks.delete(key)
          }
        })
        // Why: what lies inside the stalled root would hang too, and its neighbours go last.
        queue = readableRoots(roots).filter((entry) => !visited.has(entry.key))
        next = -1
        continue
      }
      lateFullDisks.delete(key)
      if (isDiskAlmostFull(outcome)) {
        return { reading: outcome, complete: true }
      }
      first ??= outcome
    }
  } finally {
    clearInterval(watchdog)
  }
  return { reading: first, complete: true }
}

/** A hung mount answers "no reading" so the notice loop moves on. */
function withDeadline(
  read: Promise<PerfNoticeDisk | null>,
  deadlineMs: number
): Promise<PerfNoticeDisk | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs)
  })
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer))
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
  const stale =
    !current || current.topology !== requested || now - current.readAt >= DISK_READ_INTERVAL_MS
  if (!current || (stale && current.settled)) {
    const scan = readFullestDisk(requested)
    const read = {
      topology: requested,
      readAt: now,
      settled: false,
      bounded: withDeadline(
        scan.then(({ reading }) => reading),
        DISK_READ_DEADLINE_MS
      )
    }
    void scan.then(({ reading, complete }) => {
      read.settled = true
      // Why: a partial scan must be retried when a stalled slot frees up.
      disk =
        topology === requested && complete
          ? { ...read, readAt: Date.now(), bounded: Promise.resolve(reading) }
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
    return { disk: isDiskAlmostFull(value) ? value : (lateFullDisk() ?? value) }
  })
}

function lateFullDisk(): PerfNoticeDisk | null {
  const now = Date.now()
  for (const [key, late] of lateFullDisks) {
    if (now - late.readAt < DISK_READ_INTERVAL_MS) {
      return late.disk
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
