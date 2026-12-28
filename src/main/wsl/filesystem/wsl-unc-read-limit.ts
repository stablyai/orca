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

// Reads and closes each leave the other one of the three native slots.
const withReadPermit = createWslReadLimit(2, 1)
const withClosePermit = createWslReadLimit(2, 1)
// A hung start keeps its permit until native I/O settles, leaving one slot for running distros.
const startup = new PrioritySemaphore(1)
const BOOT_WAIT_MS = 60_000
type ReadMode = 'wake' | 'stream' | 'background' | 'lookup'
const activeReads = new Map<string, { mode: ReadMode; started: number }>()
const waitingStarts = new Map<string, () => void>()

export function hasWslReadProof(distro: string): boolean {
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

export function wslReadAdmission(distro: string, signal?: AbortSignal) {
  const wait = new AbortController()
  const refuse = () => wait.abort(new WslDistroUnverifiableError(distro))
  const key = distro.toLowerCase()
  let advancedAt = performance.now()
  const check = () => {
    const local = activeReads.get(key)
    const boot = local
      ? local.mode === 'wake' || local.mode === 'stream'
      : [...activeReads.values()].some(({ mode }) => mode === 'wake')
    // A permit advances only this request. Native work advances every waiter on its distro.
    const progress = Math.max(advancedAt, local?.started ?? 0)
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
    advance: () => {
      advancedAt = performance.now()
    },
    refresh: () => {
      clearTimeout(timer)
      timer = setTimeout(refuse, WSL_UNC_RUNNING_LEASE_MS).unref()
    },
    clear: () => clearTimeout(timer)
  }
}

export async function withWslReadPermit<T>(
  distro: string | null,
  signal: AbortSignal,
  read: () => Promise<T>,
  mode: ReadMode,
  onGrant?: () => void
): Promise<T> {
  if (!distro) {
    return read()
  }
  const key = distro.toLowerCase()
  waitingStarts.get(key)?.()
  let activeMode = mode
  const run = async () => {
    activeReads.set(key, { mode: activeMode, started: performance.now() })
    try {
      return await read()
    } finally {
      activeReads.delete(key)
    }
  }
  const reserve =
    mode === 'wake' || mode === 'lookup'
      ? async (yieldDistro: () => void) => {
          const release = await reserveStartup(key, signal, yieldDistro)
          // A remapped drive can hang outside WSL. Only a cold lookup gets the boot allowance.
          activeMode = release ? 'wake' : mode
          return release
        }
      : undefined
  return withReadPermit(
    key,
    () => withWslReadSlot(key, run, signal),
    signal,
    reserve,
    onGrant,
    mode === 'background'
  )
}

function closeWslFile<T>(distro: string, close: () => Promise<T>, signal?: AbortSignal) {
  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(new WslDistroUnverifiableError(distro)),
    WSL_UNC_RUNNING_LEASE_MS
  ).unref()
  const waiting = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
  // A cancelled caller can leave, but the handle must close and keep its native permit until then.
  const pending = withClosePermit(distro, () => withWslReadSlot(distro, close))
  return waitForPromiseWithSignal(pending, waiting).finally(() => clearTimeout(timer))
}

export function wslReader(path: string, signal?: AbortSignal) {
  const distro = wslFileDistro(path)
  let cleanupSignal: AbortSignal | undefined
  return <T>(read: () => Promise<T>, operation?: 'open' | 'close') => {
    if (!distro) {
      return read()
    }
    if (operation === 'close') {
      return closeWslFile(distro, read, cleanupSignal)
    }
    const wait = wslReadAdmission(distro, signal)
    const mode = cleanupSignal ? 'stream' : 'wake'
    cleanupSignal = wait.signal
    const startUpload = () => {
      wait.clear()
      return read()
    }
    const proceed = () => withWslReadPermit(distro, wait.signal, startUpload, mode, wait.advance)
    // Wait for this distro's pending closes before opening another handle, outside the read slots.
    const pending =
      operation === 'open'
        ? withClosePermit.waitForDistro(distro, wait.signal).then(proceed)
        : proceed()
    return pending.finally(wait.clear)
  }
}
