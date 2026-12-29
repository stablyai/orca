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

function createFailOpenLease() {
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
    },
    release() {
      if (released) {
        return
      }
      released = true
      untrackChildrenForLease(leaseChildren)
    }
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
    return createFailOpenLease()
  }
  try {
    mkdirSync(leaseDir, { recursive: true, mode: 0o700 })
  } catch {
    return createFailOpenLease()
  }

  let waiterName = null
  let waiterPath = null
  let leaseName = null
  let leasePath = null
  let leasePayload = null
  let scanTransientErrors = 0
  let postClaimTransientErrors = 0
  let writeTransientErrors = 0
  const lastKnownLeases = new Map()
  const staleSuspectedSince = new Map()
  const scanOptions = {
    releasedPendingUnlinkPaths,
    onReleasedPathUnlinked: untrackActivePath,
    lastKnownLeases,
    staleSuspectedSince
  }
  const stopHeartbeat = startHeartbeat(() => leasePath ?? waiterPath, staleMs)
  const removeWaiter = () => {
    if (!waiterPath) {
      return
    }
    const target = waiterPath
    waiterPath = null
    waiterName = null
    removeTrackedFile(target)
  }
  const failOpen = () => {
    removeWaiter()
    stopHeartbeat()
    return createFailOpenLease()
  }

  try {
    for (;;) {
      if (terminationInProgress) {
        removeWaiter()
        stopHeartbeat()
        throw new Error('Typecheck aborted due to termination signal')
      }
      touchFileBestEffort(waiterPath)
      const scan = scanLeaseDir(leaseDir, Date.now(), staleMs, scanOptions)
      const position =
        waiterName && !scan.indeterminate ? waiterPosition(scan.waiters, waiterName) : null
      if (position === 0) {
        // Re-register if our waiter was reaped after sleep/suspension.
        if (waiterPath) {
          untrackActivePath(waiterPath)
        }
        waiterPath = null
        waiterName = null
      }
      const knownAllowed =
        leasesAllowAdmission(scan.leases, heapGib, budgetGib) &&
        !earlierWaitersBlockAdmission(scan.leases, scan.waiters, waiterName, heapGib, budgetGib)

      if (!knownAllowed && onWait) {
        try {
          onWait(position || null, scan.waiters.length)
        } catch {
          // A progress error must never bypass admission.
        }
      }

      if (scan.indeterminate) {
        // Never fail-open when known readable leases/waiters already exhaust capacity.
        if (!knownAllowed) {
          scanTransientErrors = 0
          await delay(pollMs)
          continue
        }
        if (++scanTransientErrors >= MAX_TRANSIENT_FS_RETRIES) {
          return failOpen()
        }
        await delay(pollMs)
        continue
      }
      scanTransientErrors = 0

      if (knownAllowed) {
        const claimMs = Date.now()
        const name = `${LEASE_FILE_PREFIX}${String(claimMs).padStart(15, '0')}-${process.pid}-${randomUUID().slice(0, 8)}${LEASE_SUFFIX}`
        const payload = {
          schema: LEASE_SCHEMA,
          pid: process.pid,
          heapGib,
          budgetGib,
          startedAtMs: claimMs
        }
        const written = writeAtomicRecord(leaseDir, name, payload)
        if (written.status === 'fatal') {
          return failOpen()
        }
        if (written.status === 'transient') {
          if (++writeTransientErrors >= MAX_TRANSIENT_FS_RETRIES) {
            return failOpen()
          }
          await delay(pollMs)
          continue
        }
        if (written.status === 'collision') {
          await delay(pollMs)
          continue
        }
        writeTransientErrors = 0
        // Re-verify after atomic rename; respect every active lease's budget and exclusivity.
        const after = scanLeaseDir(leaseDir, Date.now(), staleMs, scanOptions)
        const hasSelf = after.leases.some((lease) => lease.name === name)
        if (
          !terminationInProgress &&
          !after.indeterminate &&
          hasSelf &&
          leasesValidAfterClaim(after.leases)
        ) {
          postClaimTransientErrors = 0
          leaseName = name
          leasePath = written.filePath
          leasePayload = payload
          trackActivePath(leasePath)
          removeWaiter()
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
              if (Number.isInteger(child.pid) && child.pid > 0 && leaseName && leasePayload) {
                const childStartTicks = readProcessStartTicks(child.pid)
                // Persist childPid + start ticks with retry so even SIGKILL of the wrapper preserves reservation until tsc exits.
                persistChildPidWithRetry(
                  leaseDir,
                  leaseName,
                  {
                    ...leasePayload,
                    childPid: child.pid,
                    ...(childStartTicks ? { childStartTicks } : {})
                  },
                  () => !released && !terminationInProgress
                )
              }
            },
            release() {
              if (released) {
                return
              }
              released = true
              stopHeartbeat()
              untrackChildrenForLease(leaseChildren)
              const target = leasePath
              leasePath = null
              if (target) {
                removeTrackedFile(target)
              }
            }
          }
        }
        await unlinkBackingOffClaim(written.filePath)
        if (terminationInProgress) {
          removeWaiter()
          stopHeartbeat()
          throw new Error('Typecheck aborted due to termination signal')
        }
        if (after.indeterminate) {
          const otherLeases = after.leases.filter((lease) => lease.name !== name)
          if (!leasesAllowAdmission(otherLeases, heapGib, budgetGib)) {
            postClaimTransientErrors = 0
          } else if (++postClaimTransientErrors >= MAX_TRANSIENT_FS_RETRIES) {
            return failOpen()
          }
          await delay(pollMs)
          continue
        }
        postClaimTransientErrors = 0
      } else {
        postClaimTransientErrors = 0
      }

      if (!waiterPath) {
        const waitMs = Date.now()
        const candidateName = `${LEASE_FILE_PREFIX}${String(waitMs).padStart(15, '0')}-${process.pid}-${randomUUID().slice(0, 8)}${WAITER_SUFFIX}`
        const writtenWaiter = writeAtomicRecord(leaseDir, candidateName, {
          schema: LEASE_SCHEMA,
          pid: process.pid,
          heapGib,
          budgetGib,
          startedAtMs: waitMs
        })
        if (writtenWaiter.status === 'ok') {
          writeTransientErrors = 0
          waiterName = candidateName
          waiterPath = writtenWaiter.filePath
          trackActivePath(waiterPath)
        }
        // Waiter publication is best-effort fairness; never fail-open over known capacity exhaustion.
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
