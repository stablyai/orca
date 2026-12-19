import { statfs } from 'node:fs/promises'
import { webContents } from 'electron'
import {
  isDiskAlmostFull,
  type PerfNoticeDisk,
  type PerfNoticeMemory,
  type PerfNoticeSignalRequest,
  type PerfNoticeSignals
} from '../../shared/diagnostics/perf-notice-signals'
import { getLoadedBrowserHub, type BrowserHub } from '../browser/hub/browser-hub-loader'
import { availablePhysicalKB, windowsCommitHeadroomKB } from '../memory/system-memory-pressure'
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

function readMemorySignal(): PerfNoticeMemory | null {
  try {
    const info = process.getSystemMemoryInfo()
    const availableKB = availablePhysicalKB(process.platform, info)
    const totalKB = Number.isFinite(info.total) && info.total > 0 ? info.total : null
    // Windows swapFree is commit headroom; elsewhere it is swap free (system-memory-pressure).
    const swapFreeKB = windowsCommitHeadroomKB(info)
    const swapTotalKB =
      Number.isFinite(info.swapTotal) && info.swapTotal > 0 ? info.swapTotal : null
    // Physical unavailable must not drop a valid swap/commit reading: the predicate
    // can still count swap-only pressure from those fields alone.
    if ((availableKB === null || totalKB === null) && swapFreeKB === null) {
      return null
    }
    return {
      availableBytes: availableKB === null ? null : availableKB * 1024,
      totalBytes: totalKB === null ? null : totalKB * 1024,
      swapTotalBytes: swapTotalKB === null ? null : swapTotalKB * 1024,
      swapFreeBytes: swapFreeKB === null ? null : swapFreeKB * 1024
    }
  } catch {
    return null
  }
}

/** Cached for 10 minutes per set of roots. Callers share the scan and its deadline.
 *  A memory-only request (includeDisk false) returns immediately: it never starts,
 *  joins, or waits for a disk scan, so a slow scan cannot delay the memory warning. */
export function readPerfNoticeSignals(
  store: PerfNoticeSignalStore,
  request?: PerfNoticeSignalRequest
): Promise<PerfNoticeSignals> {
  const memory = readMemorySignal()
  if (request?.includeDisk === false) {
    return Promise.resolve({ disk: null, memory })
  }
  const roots = localWorktreeRoots(store)
  const key = [...roots.values()].join('\0')
  if (!topology || topology.key !== key) {
    topology = { key, roots }
  }
  if (roots.size === 0) {
    return Promise.resolve({ disk: null, memory })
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
    return Promise.resolve({ disk: null, memory })
  }
  return current.bounded.then((value) => {
    if (topology !== requested) {
      return { disk: null, memory }
    }
    // A workspace can disappear during the await without another renderer requesting a scan.
    if (value && isDiskAlmostFull(value.disk) && !localWorktreeRoots(store).has(value.key)) {
      return { disk: null, memory }
    }
    return { disk: value?.disk ?? null, memory }
  })
}

/** Mirrors the discard IPC's admission, so the notice never counts a tab Memory Saver would keep. */
function canMemorySaverFree(hub: BrowserHub, pageId: string): boolean {
  const { browserManager } = hub
  if (browserManager.isGuestMemoryProtected(pageId)) {
    return false
  }
  const guestId = browserManager.getGuestWebContentsId(pageId)
  const guest = guestId === null ? undefined : webContents.fromId(guestId)
  return (
    !!guest &&
    hub.readBrowserGuestDiscardAdmission(guest, true).protection === 'discardable' &&
    (hub.canReserveBrowserPageDiscard(pageId, guest) ||
      hub.canFreeBrowserClientPageGuest(pageId, guest))
  )
}

/** Asked only when the hidden-tabs notice could show, so idle reads never touch browser state. */
export function countHiddenBrowserPages(hiddenForMs: number): number {
  const hub = getLoadedBrowserHub()
  // No hub means no browser page has ever loaded.
  return hub && Number.isFinite(hiddenForMs) && hiddenForMs > 0
    ? hub
        .getBrowserPageIdleDiscard()
        .countHiddenLoadedPages(hiddenForMs, (pageId) => canMemorySaverFree(hub, pageId))
    : 0
}
