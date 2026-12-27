import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { createWslReadLimit, withWslReadSlot } from '#shared/file-access/wsl-read-limit'
import {
  hasWslRunningProofWithin,
  onWslDistroGateNote,
  listConfirmedRunningWslDistros,
  wasWslDistroStartedByActSince,
  wasWslDistroStartedByActSinceLastStop
} from '../discovery/wsl-background-distro-gate'
import { wasWslDistroSeenRunningWithin } from '../discovery/wsl-distro-seen-running'
import { wslMappedDriveDistroForPath } from './wsl-mapped-drive-last-known-read'
import { WslDistroUnverifiableError, WSL_UNC_RUNNING_LEASE_MS } from './wsl-unc-access-gate'

// Leave a slot to close handles even if all native reads stall.
const withReadPermit = createWslReadLimit(2, 1)
// A hung start keeps its permit until native I/O settles, leaving one slot for running distros.
const startup = new PrioritySemaphore(1)
const BOOT_WAIT_MS = 60_000
type ReadMode = 'wake' | 'stream'
const activeReads = new Map<string, { mode: ReadMode; started: number }>()
const waitingStarts = new Map<string, () => void>()

function hasWslReadProof(distro: string): boolean {
  return (
    wasWslDistroSeenRunningWithin(distro, WSL_UNC_RUNNING_LEASE_MS) ||
    hasWslRunningProofWithin(distro, WSL_UNC_RUNNING_LEASE_MS)
  )
}

function alreadyStarted(distro: string): boolean {
  const started = wasWslDistroStartedByActSince(
    distro,
    performance.now() - WSL_UNC_RUNNING_LEASE_MS
  )
  return hasWslReadProof(distro) || (started && wasWslDistroStartedByActSinceLastStop(distro))
}

async function reserveStartup(distro: string, signal: AbortSignal, yieldDistro: () => void) {
  if (alreadyStarted(distro)) {
    return undefined
  }
  const running = new AbortController()
  const slot = startup.acquire(0, AbortSignal.any([signal, running.signal]))
  if (signal.aborted || !startup.pendingCount) {
    return slot
  }
  yieldDistro()
  const check = () => {
    if (alreadyStarted(distro)) {
      running.abort()
    }
  }
  waitingStarts.set(distro, check)
  const unsubscribe = onWslDistroGateNote((note) => {
    if (note.kind === 'woken' && note.distro.toLowerCase() === distro) {
      check()
    }
  })
  // Never wait for a status probe once the native slot becomes free.
  void listConfirmedRunningWslDistros({
    startedAfter: performance.now() - WSL_UNC_RUNNING_LEASE_MS
  }).then(check)
  try {
    return await slot
  } catch (error) {
    if (error !== running.signal.reason) {
      throw error
    }
    return undefined
  } finally {
    unsubscribe()
    waitingStarts.delete(distro)
  }
}

export function wslFileDistro(path: string) {
  return process.platform === 'win32'
    ? (parseWslUncPath(path)?.distro ?? wslMappedDriveDistroForPath(path))
    : null
}

function wslReadAdmission(distro: string, signal?: AbortSignal) {
  const wait = new AbortController()
  const refuse = () => wait.abort(new WslDistroUnverifiableError(distro))
  const key = distro.toLowerCase()
  const queuedAt = performance.now()
  const check = () => {
    const local = activeReads.get(key)
    const boot = local || [...activeReads.values()].some(({ mode }) => mode === 'wake')
    // A new native operation resets the stall deadline for its own distro.
    const progress = Math.max(queuedAt, local?.started ?? 0)
    const remaining =
      progress + (boot ? BOOT_WAIT_MS : WSL_UNC_RUNNING_LEASE_MS) - performance.now()
    if (remaining > 0) {
      timer = setTimeout(check, Math.ceil(remaining)).unref()
    } else {
      refuse()
    }
  }
  let timer = setTimeout(check, WSL_UNC_RUNNING_LEASE_MS).unref()
  return {
    signal: signal ? AbortSignal.any([signal, wait.signal]) : wait.signal,
    clear: () => clearTimeout(timer)
  }
}

async function withWslReadPermit<T>(
  distro: string | null,
  signal: AbortSignal,
  read: () => Promise<T>,
  mode: ReadMode
): Promise<T> {
  if (!distro) {
    return read()
  }
  const key = distro.toLowerCase()
  waitingStarts.get(key)?.()
  const run = async () => {
    activeReads.set(key, { mode, started: performance.now() })
    try {
      return await read()
    } finally {
      activeReads.delete(key)
    }
  }
  const reserve =
    mode === 'wake'
      ? (yieldDistro: () => void) => reserveStartup(key, signal, yieldDistro)
      : undefined
  return withReadPermit(key, () => withWslReadSlot(key, run, signal), signal, reserve)
}

export function wslReader(path: string, signal?: AbortSignal) {
  const distro = wslFileDistro(path)
  let cleanupSignal: AbortSignal | undefined
  return <T>(read: () => Promise<T>, operation?: 'close') => {
    if (!distro) {
      return read()
    }
    if (operation === 'close') {
      // A cancelled or expired read still schedules cleanup without delaying the upload abort.
      return waitForPromiseWithSignal(withWslReadSlot(distro, read), cleanupSignal)
    }
    const wait = wslReadAdmission(distro, signal)
    const mode = cleanupSignal ? 'stream' : 'wake'
    cleanupSignal = wait.signal
    const startUpload = () => {
      wait.clear()
      return read()
    }
    return withWslReadPermit(distro, wait.signal, startUpload, mode).finally(wait.clear)
  }
}
