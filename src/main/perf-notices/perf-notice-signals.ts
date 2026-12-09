import { statfs } from 'node:fs/promises'
import { webContents } from 'electron'
import {
  isDiskAlmostFull,
  type PerfNoticeDisk,
  type PerfNoticeSignals
} from '../../shared/diagnostics/perf-notice-signals'
import { getBrowserPageIdleDiscard } from '../browser/guest-lifecycle/browser-page-idle-discard'
import { canReserveBrowserPageDiscard } from '../browser/guest-lifecycle/browser-page-memory'
import { canFreeBrowserClientPageGuest } from '../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { browserManager } from '../browser/guest-lifecycle/manager/browser-manager'
import { readBrowserGuestDiscardAdmission } from '../browser/guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { localWorktreeRoots, type PerfNoticeSignalStore } from './perf-notice-worktree-roots'

const DISK_READ_INTERVAL_MS = 10 * 60_000
const DISK_READ_DEADLINE_MS = 15_000

type DiskReading = { key: string; disk: PerfNoticeDisk }
type DiskTopology = { key: string; roots: Map<string, string> }
let topology: DiskTopology | null = null

// A timed-out scan still owns the native slot until its filesystem read settles.
let callInFlight = false
let disk: {
  topology: DiskTopology
  readAt: number
  settled: boolean
  bounded: Promise<DiskReading | null>
} | null = null

async function statDisk(path: string): Promise<PerfNoticeDisk | null> {
  try {
    const stats = await statfs(path)
    return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize }
  } catch {
    // A root not created yet, or on an unplugged volume, has no workspaces to clean up.
    return null
  }
}

async function readFullestDisk(requested: DiskTopology): Promise<DiskReading | null> {
  let first: DiskReading | null = null
  for (const [key, path] of requested.roots) {
    if (topology !== requested) {
      return null
    }
    callInFlight = true
    let value: PerfNoticeDisk | null
    try {
      value = await statDisk(path)
    } finally {
      callInFlight = false
    }
    if (value && isDiskAlmostFull(value)) {
      return { key, disk: value }
    }
    if (value && !first) {
      first = { key, disk: value }
    }
  }
  return first
}

function withDeadline(read: Promise<DiskReading | null>): Promise<DiskReading | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DISK_READ_DEADLINE_MS)
  })
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer))
}

/** Cached for 10 minutes per set of roots. Callers share the scan and its deadline. */
export function readPerfNoticeSignals(
  store: PerfNoticeSignalStore,
  profileDirectory?: string
): Promise<PerfNoticeSignals> {
  const roots = localWorktreeRoots(store)
  if (profileDirectory) {
    roots.set(profileDirectory, profileDirectory)
  }
  const key = [...roots.values()].join('\0')
  if (!topology || topology.key !== key) {
    topology = { key, roots }
  }
  if (roots.size === 0) {
    return Promise.resolve({ disk: null })
  }
  const requested = topology
  const now = Date.now()
  let current = disk
  const stale =
    !current || current.topology !== requested || now - current.readAt >= DISK_READ_INTERVAL_MS
  if (!callInFlight && (!current || (current.settled && stale))) {
    const scan = readFullestDisk(requested)
    const read = { topology: requested, readAt: now, settled: false, bounded: withDeadline(scan) }
    void read.bounded.then(() => {
      read.settled = true
    })
    // A scan that outlives the watchdog still supplies the next check if its roots are current.
    void scan.then((value) => {
      if (disk === read && topology === requested) {
        disk = { ...read, readAt: Date.now(), settled: true, bounded: Promise.resolve(value) }
      }
    })
    current = disk = read
  }
  if (!current || current.topology !== requested) {
    return Promise.resolve({ disk: null })
  }
  return current.bounded.then((value) => {
    if (topology !== requested) {
      return { disk: null }
    }
    // A workspace can disappear during the await without another renderer requesting a scan.
    if (
      value &&
      isDiskAlmostFull(value.disk) &&
      value.key !== profileDirectory &&
      !localWorktreeRoots(store).has(value.key)
    ) {
      return { disk: null }
    }
    return { disk: value?.disk ?? null }
  })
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
