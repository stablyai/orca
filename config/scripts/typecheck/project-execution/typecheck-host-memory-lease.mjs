import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import {
  DEFAULT_LEASE_DIR,
  earlierWaitersBlockAdmission,
  isProcessAlive,
  LEASE_FILE_PREFIX,
  LEASE_SCHEMA,
  LEASE_SUFFIX,
  leasesAllowAdmission,
  leasesValidAfterClaim,
  persistChildPidWithRetry,
  readProcessStartTicks,
  scanLeaseDir,
  touchFileBestEffort,
  tryUnlinkSync,
  WAITER_SUFFIX,
  writeAtomicRecord
} from './typecheck-host-memory-lease-store.mjs'

const DEFAULT_POLL_MS = 250
const DEFAULT_STALE_MS = 60_000
const MAX_TRANSIENT_FS_RETRIES = 8
const SIGNAL_CHILD_TERM_WAIT_MS = 1_500
const SIGNAL_CHILD_KILL_WAIT_MS = 500
const UNLINK_RETRY_DELAYS_MS = [20, 40, 80, 160, 320]

const activeLeasePaths = new Set()
const releasedPendingUnlinkPaths = new Set()
const activeChildren = new Set()
let cleanupHandlersRegistered = false
let terminationInProgress = false

export function isHostTypecheckTerminating() {
  return terminationInProgress
}

function scheduleUnlinkRetry(filePath, attempt = 0) {
  if (tryUnlinkSync(filePath)) {
    releasedPendingUnlinkPaths.delete(filePath)
    untrackActivePath(filePath)
    return
  }
  if (attempt >= UNLINK_RETRY_DELAYS_MS.length) {
    return
  }
  const timer = setTimeout(
    () => scheduleUnlinkRetry(filePath, attempt + 1),
    UNLINK_RETRY_DELAYS_MS[attempt]
  )
  timer.unref?.()
}

function removeTrackedFile(filePath) {
  releasedPendingUnlinkPaths.add(filePath)
  if (tryUnlinkSync(filePath)) {
    releasedPendingUnlinkPaths.delete(filePath)
    untrackActivePath(filePath)
    return
  }
  scheduleUnlinkRetry(filePath)
}

function killChildSafe(child, signal) {
  try {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal)
    }
  } catch {
    // Child already exited.
  }
}

function cleanupAllActiveLeases() {
  for (const leasePath of activeLeasePaths) {
    tryUnlinkSync(leasePath)
  }
  activeLeasePaths.clear()
  for (const pendingPath of releasedPendingUnlinkPaths) {
    tryUnlinkSync(pendingPath)
  }
  releasedPendingUnlinkPaths.clear()
}

function onExit() {
  for (const child of activeChildren) {
    killChildSafe(child, 'SIGKILL')
  }
  activeChildren.clear()
  cleanupAllActiveLeases()
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForChildrenToExit(children, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const stillAlive = children.some(
      (child) =>
        child.exitCode === null &&
        child.signalCode === null &&
        (!child.pid || isProcessAlive(child.pid))
    )
    if (!stillAlive) {
      return true
    }
    await delay(25)
  }
  return false
}

function finalizeTerminationSignal(signal) {
  cleanupAllActiveLeases()
  detachCleanupHandlers()
  if (process.listenerCount(signal) > 0) {
    return
  }
  if (process.platform === 'win32') {
    process.exit({ SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }[signal])
  }
  process.kill(process.pid, signal)
}

async function handleTerminationSignal(signal) {
  if (terminationInProgress) {
    for (const child of activeChildren) {
      killChildSafe(child, 'SIGKILL')
    }
    activeChildren.clear()
    finalizeTerminationSignal(signal)
    return
  }
  terminationInProgress = true
  // Terminate surviving compiler processes before releasing leases so RAM is freed before peer admission.
  const killSignal = process.platform === 'win32' ? 'SIGTERM' : signal
  while (activeChildren.size > 0) {
    const children = [...activeChildren]
    for (const child of children) {
      killChildSafe(child, killSignal)
    }
    const exited = await waitForChildrenToExit(children, SIGNAL_CHILD_TERM_WAIT_MS)
    if (!exited) {
      for (const child of children) {
        killChildSafe(child, 'SIGKILL')
      }
      await waitForChildrenToExit(children, SIGNAL_CHILD_KILL_WAIT_MS)
    }
    for (const child of children) {
      activeChildren.delete(child)
    }
  }
  finalizeTerminationSignal(signal)
}

const onSighup = () => {
  void handleTerminationSignal('SIGHUP')
}
const onSigint = () => {
  void handleTerminationSignal('SIGINT')
}
const onSigterm = () => {
  void handleTerminationSignal('SIGTERM')
}

function attachCleanupHandlers() {
  if (cleanupHandlersRegistered) {
    return
  }
  cleanupHandlersRegistered = true
  process.once('exit', onExit)
  process.on('SIGHUP', onSighup)
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
}

function detachCleanupHandlers() {
  if (!cleanupHandlersRegistered) {
    return
  }
  cleanupHandlersRegistered = false
  process.off('exit', onExit)
  process.off('SIGHUP', onSighup)
  process.off('SIGINT', onSigint)
  process.off('SIGTERM', onSigterm)
}

function trackActivePath(filePath) {
  activeLeasePaths.add(filePath)
  if (activeLeasePaths.size === 1) {
    attachCleanupHandlers()
  }
}

function untrackActivePath(filePath) {
  activeLeasePaths.delete(filePath)
  if (activeLeasePaths.size === 0 && activeChildren.size === 0) {
    detachCleanupHandlers()
  }
}

function startHeartbeat(getFilePath, staleMs) {
  const intervalMs = Math.max(50, Math.floor(staleMs / 4))
  const timer = setInterval(() => touchFileBestEffort(getFilePath()), intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

async function unlinkBackingOffClaim(filePath) {
  releasedPendingUnlinkPaths.add(filePath)
  if (tryUnlinkSync(filePath)) {
    releasedPendingUnlinkPaths.delete(filePath)
    return
  }
  for (const waitMs of UNLINK_RETRY_DELAYS_MS) {
    await delay(waitMs)
    if (tryUnlinkSync(filePath)) {
      releasedPendingUnlinkPaths.delete(filePath)
      return
    }
  }
  // Keep filePath in releasedPendingUnlinkPaths so subsequent scans ignore and retry unlinking it.
  trackActivePath(filePath)
}

function trackChildForLease(child, leaseChildren) {
  leaseChildren.add(child)
  activeChildren.add(child)
  attachCleanupHandlers()
  const detach = () => {
    leaseChildren.delete(child)
    activeChildren.delete(child)
    if (activeLeasePaths.size === 0 && activeChildren.size === 0) {
      detachCleanupHandlers()
    }
  }
  child.once?.('close', detach)
  child.once?.('exit', detach)
}

function untrackChildrenForLease(leaseChildren) {
  for (const child of leaseChildren) {
    activeChildren.delete(child)
  }
  leaseChildren.clear()
  if (activeLeasePaths.size === 0 && activeChildren.size === 0) {
    detachCleanupHandlers()
  }
}

/** What a caller holds: it attaches the compiler processes that use the memory and releases when done.
 *  Without callbacks no host memory is reserved, but signals still stop the attached processes. */
function createLeaseHandle({ onAttach, onRelease } = {}) {
  let released = false
  const leaseChildren = new Set()
  return {
    attachChild(child) {
      if (!child) {
        return
      }
      if (terminationInProgress) {
        killChildSafe(child, 'SIGKILL')
        return
      }
      if (released) {
        return
      }
      trackChildForLease(child, leaseChildren)
      onAttach?.(child, () => !released && !terminationInProgress)
    },
    release() {
      if (released) {
        return
      }
      released = true
      untrackChildrenForLease(leaseChildren)
      onRelease?.()
    }
  }
}

function newMemoryRecord(suffix, heapGib, budgetGib) {
  const startedAtMs = Date.now()
  return {
    name: `${LEASE_FILE_PREFIX}${String(startedAtMs).padStart(15, '0')}-${process.pid}-${randomUUID().slice(0, 8)}${suffix}`,
    payload: { schema: LEASE_SCHEMA, pid: process.pid, heapGib, budgetGib, startedAtMs }
  }
}

/** Keeps the reservation even after SIGKILL of this process, until the compiler exits. */
function persistChildPid(leaseDir, { name, payload }, child, isStillActive) {
  if (!Number.isInteger(child.pid) || child.pid <= 0) {
    return
  }
  const childStartTicks = readProcessStartTicks(child.pid)
  persistChildPidWithRetry(
    leaseDir,
    name,
    { ...payload, childPid: child.pid, ...(childStartTicks ? { childStartTicks } : {}) },
    isStillActive
  )
}

/** This process's place in the queue: a file that later arrivals let go first. */
class QueuePlace {
  name = null
  path = null

  constructor(leaseDir, heapGib, budgetGib) {
    this.leaseDir = leaseDir
    this.heapGib = heapGib
    this.budgetGib = budgetGib
  }

  /** Best effort. True if the file was written. */
  take() {
    const { name, payload } = newMemoryRecord(WAITER_SUFFIX, this.heapGib, this.budgetGib)
    const written = writeAtomicRecord(this.leaseDir, name, payload)
    if (written.status !== 'ok') {
      return false
    }
    this.name = name
    this.path = written.filePath
    trackActivePath(this.path)
    return true
  }

  /** Another process deleted the file, for example after this machine slept. */
  noteReaped() {
    if (this.path) {
      untrackActivePath(this.path)
    }
    this.name = null
    this.path = null
  }

  leave() {
    const { path } = this
    if (!path) {
      return
    }
    this.name = null
    this.path = null
    removeTrackedFile(path)
  }
}

function waiterPosition(waiters, waiterName) {
  let present = false
  let position = 1
  for (const { name } of waiters) {
    if (name === waiterName) {
      present = true
    } else if (name < waiterName) {
      position++
    }
  }
  return present ? position : 0
}

/**
 * Coordinates cross-worktree typecheck memory usage on the same host via per-user temp lease files
 * so concurrent cold `pnpm tc` / `pnpm tc:web` runs wait for heap budget instead of OOMing the host.
 */
export async function acquireHostTypecheckLease({
  heapGib,
  budgetGib,
  leaseDir = process.env.ORCA_TYPECHECK_LEASE_DIR || DEFAULT_LEASE_DIR,
  pollMs = DEFAULT_POLL_MS,
  staleMs = DEFAULT_STALE_MS,
  onWait
}) {
  if (terminationInProgress) {
    throw new Error('Typecheck aborted due to termination signal')
  }
  if (!Number.isFinite(heapGib) || heapGib <= 0 || !Number.isFinite(budgetGib) || budgetGib <= 0) {
    return createLeaseHandle()
  }
  try {
    mkdirSync(leaseDir, { recursive: true, mode: 0o700 })
  } catch {
    return createLeaseHandle()
  }

  let leasePath = null
  let scanTransientErrors = 0
  let postClaimTransientErrors = 0
  let writeTransientErrors = 0
  const queuePlace = new QueuePlace(leaseDir, heapGib, budgetGib)
  const scanOptions = {
    releasedPendingUnlinkPaths,
    onReleasedPathUnlinked: untrackActivePath,
    lastKnownLeases: new Map(),
    staleSuspectedSince: new Map()
  }
  const stopHeartbeat = startHeartbeat(() => leasePath ?? queuePlace.path, staleMs)
  const stopWaiting = () => {
    queuePlace.leave()
    stopHeartbeat()
  }
  const failOpen = () => {
    stopWaiting()
    return createLeaseHandle()
  }
  const throwIfTerminating = () => {
    if (terminationInProgress) {
      stopWaiting()
      throw new Error('Typecheck aborted due to termination signal')
    }
  }

  try {
    for (;;) {
      throwIfTerminating()
      touchFileBestEffort(queuePlace.path)
      const scan = scanLeaseDir(leaseDir, Date.now(), staleMs, scanOptions)
      const position =
        queuePlace.name && !scan.indeterminate
          ? waiterPosition(scan.waiters, queuePlace.name)
          : null
      if (position === 0) {
        queuePlace.noteReaped()
      }
      const knownAllowed =
        leasesAllowAdmission(scan.leases, heapGib, budgetGib) &&
        !earlierWaitersBlockAdmission(
          scan.leases,
          scan.waiters,
          queuePlace.name,
          heapGib,
          budgetGib
        )

      if (!knownAllowed && onWait) {
        try {
          onWait(position || null, scan.waiters.length)
        } catch {
          // A progress error must never bypass admission.
        }
      }

      if (scan.indeterminate) {
        // Never fail-open when known readable leases/waiters already exhaust capacity.
        scanTransientErrors = knownAllowed ? scanTransientErrors + 1 : 0
        if (scanTransientErrors >= MAX_TRANSIENT_FS_RETRIES) {
          return failOpen()
        }
        await delay(pollMs)
        continue
      }
      scanTransientErrors = 0

      if (knownAllowed) {
        const claim = newMemoryRecord(LEASE_SUFFIX, heapGib, budgetGib)
        const written = writeAtomicRecord(leaseDir, claim.name, claim.payload)
        if (written.status === 'fatal') {
          return failOpen()
        }
        if (written.status !== 'ok') {
          if (
            written.status === 'transient' &&
            ++writeTransientErrors >= MAX_TRANSIENT_FS_RETRIES
          ) {
            return failOpen()
          }
          await delay(pollMs)
          continue
        }
        writeTransientErrors = 0
        // Re-verify after atomic rename; respect every active lease's budget and exclusivity.
        const after = scanLeaseDir(leaseDir, Date.now(), staleMs, scanOptions)
        const hasSelf = after.leases.some((lease) => lease.name === claim.name)
        if (
          !terminationInProgress &&
          !after.indeterminate &&
          hasSelf &&
          leasesValidAfterClaim(after.leases)
        ) {
          leasePath = written.filePath
          trackActivePath(leasePath)
          queuePlace.leave()
          return createLeaseHandle({
            onAttach: (child, isStillActive) =>
              persistChildPid(leaseDir, claim, child, isStillActive),
            onRelease() {
              stopHeartbeat()
              leasePath = null
              removeTrackedFile(written.filePath)
            }
          })
        }
        await unlinkBackingOffClaim(written.filePath)
        throwIfTerminating()
        if (after.indeterminate) {
          const otherLeases = after.leases.filter((lease) => lease.name !== claim.name)
          if (!leasesAllowAdmission(otherLeases, heapGib, budgetGib)) {
            postClaimTransientErrors = 0
          } else if (++postClaimTransientErrors >= MAX_TRANSIENT_FS_RETRIES) {
            return failOpen()
          }
          await delay(pollMs)
          continue
        }
      }
      postClaimTransientErrors = 0

      // Waiter publication is best-effort fairness; never fail-open over known capacity exhaustion.
      if (!queuePlace.path && queuePlace.take()) {
        writeTransientErrors = 0
      }
      await delay(pollMs)
    }
  } catch (error) {
    if (terminationInProgress) {
      throw error
    }
    return failOpen()
  }
}
