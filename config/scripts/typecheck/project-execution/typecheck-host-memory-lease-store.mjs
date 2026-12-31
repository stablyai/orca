import { randomUUID } from 'node:crypto'
import {
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

export const LEASE_SCHEMA = 'orca-typecheck-lease-v1'
export const LEASE_FILE_PREFIX = 'orca-tc-'
export const LEASE_SUFFIX = '.lease.json'
export const WAITER_SUFFIX = '.wait.json'

const LEASE_NAME_RE = /^orca-tc-\d{15}-\d+-[0-9a-f]{8}\.lease\.json$/
const WAITER_NAME_RE = /^orca-tc-\d{15}-\d+-[0-9a-f]{8}\.wait\.json$/
const TMP_NAME_RE = /^orca-tc-\d{15}-\d+-[0-9a-f]{8}\.(?:lease|wait)\.json\.[0-9a-f]{8}\.tmp$/
const MIN_RECYCLED_PID_CEILING_MS = 30 * 60_000
const MIN_UNVERIFIED_ORPHAN_CHILD_CEILING_MS = 2 * 60 * 60_000
const CHILD_PID_PERSIST_RETRY_DELAYS_MS = [25, 75, 150]

function resolveUserLeaseKey() {
  if (typeof process.getuid === 'function') {
    return `uid-${process.getuid()}`
  }
  let raw = process.env.USERNAME || process.env.USER || ''
  if (!raw) {
    try {
      raw = userInfo().username
    } catch {
      raw = 'default'
    }
  }
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_') || 'default'
}

// Not tmpdir() on POSIX: agents set their own TMPDIR, and leases in different directories never meet.
const LEASE_PARENT = process.platform === 'win32' ? tmpdir() : '/tmp'

/** Where every worktree of this user finds the host's `name` leases. */
export function hostLeaseDirectory(name) {
  return join(LEASE_PARENT, `orca-${name}-leases-${resolveUserLeaseKey()}`)
}

export const DEFAULT_LEASE_DIR = hostLeaseDirectory('typecheck')

export function isTransientLockError(error) {
  const code = error?.code
  if (code === 'EBUSY') {
    return true
  }
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')
}

export function tryUnlinkSync(filePath) {
  try {
    unlinkSync(filePath)
    return true
  } catch (error) {
    return error?.code === 'ENOENT'
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** Reads Linux /proc/<pid>/stat starttime ticks so recycled PIDs can be distinguished from live children. */
export function readProcessStartTicks(pid) {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) {
    return null
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const closeParen = stat.lastIndexOf(')')
    if (closeParen === -1) {
      return null
    }
    const fields = stat
      .slice(closeParen + 2)
      .trim()
      .split(/\s+/)
    // Field 22 in /proc/<pid>/stat is index 19 after the closing ')' of comm.
    const startTicks = fields[19]
    return startTicks && /^\d+$/.test(startTicks) ? startTicks : null
  } catch {
    return null
  }
}

export function touchFileBestEffort(filePath) {
  if (!filePath) {
    return
  }
  const now = new Date()
  try {
    utimesSync(filePath, now, now)
  } catch {
    // Ignore transient FS errors; next heartbeat retries.
  }
}

export function writeAtomicRecord(leaseDir, finalName, payload) {
  const finalPath = join(leaseDir, finalName)
  const tmpPath = join(leaseDir, `${finalName}.${randomUUID().slice(0, 8)}.tmp`)
  try {
    writeFileSync(tmpPath, JSON.stringify(payload), { flag: 'wx' })
    renameSync(tmpPath, finalPath)
    return { status: 'ok', filePath: finalPath }
  } catch (error) {
    tryUnlinkSync(tmpPath)
    if (error?.code === 'EEXIST') {
      return { status: 'collision' }
    }
    if (isTransientLockError(error)) {
      return { status: 'transient' }
    }
    return { status: 'fatal' }
  }
}

export function persistChildPidWithRetry(leaseDir, leaseName, payload, isStillActive, attempt = 0) {
  if (!isStillActive()) {
    return
  }
  const written = writeAtomicRecord(leaseDir, leaseName, payload)
  if (written.status !== 'transient' || attempt >= CHILD_PID_PERSIST_RETRY_DELAYS_MS.length) {
    return
  }
  const timer = setTimeout(
    () => persistChildPidWithRetry(leaseDir, leaseName, payload, isStillActive, attempt + 1),
    CHILD_PID_PERSIST_RETRY_DELAYS_MS[attempt]
  )
  timer.unref?.()
}

function isTrackedChildAlive(record) {
  if (
    !Number.isInteger(record.childPid) ||
    record.childPid <= 0 ||
    record.childPid === process.pid ||
    !isProcessAlive(record.childPid)
  ) {
    return false
  }
  if (typeof record.childStartTicks === 'string' && record.childStartTicks.length > 0) {
    const currentTicks = readProcessStartTicks(record.childPid)
    if (currentTicks !== null && currentTicks !== record.childStartTicks) {
      return false
    }
  }
  return true
}

function isLeaseRecordAlive(record) {
  return isProcessAlive(record.pid) || isTrackedChildAlive(record)
}

function isValidLeaseRecord(record) {
  return (
    record &&
    record.schema === LEASE_SCHEMA &&
    typeof record.heapGib === 'number' &&
    record.heapGib > 0 &&
    typeof record.budgetGib === 'number' &&
    record.budgetGib > 0 &&
    typeof record.startedAtMs === 'number'
  )
}

export function scanLeaseDir(
  leaseDir,
  nowMs,
  staleMs,
  {
    releasedPendingUnlinkPaths,
    onReleasedPathUnlinked,
    lastKnownLeases = new Map(),
    staleSuspectedSince = new Map()
  }
) {
  let entries
  try {
    entries = readdirSync(leaseDir)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      lastKnownLeases.clear()
      staleSuspectedSince.clear()
      return { leases: [], waiters: [], indeterminate: false }
    }
    // Preserve still-live observed reservations across transient directory enumeration failures.
    const retained = []
    for (const [cachedName, cached] of lastKnownLeases) {
      if (releasedPendingUnlinkPaths.has(cached.filePath)) {
        if (tryUnlinkSync(cached.filePath)) {
          releasedPendingUnlinkPaths.delete(cached.filePath)
          onReleasedPathUnlinked(cached.filePath)
        }
        lastKnownLeases.delete(cachedName)
        continue
      }
      if (!isLeaseRecordAlive(cached)) {
        lastKnownLeases.delete(cachedName)
        continue
      }
      try {
        statSync(cached.filePath)
        retained.push(cached)
      } catch (statError) {
        if (statError?.code === 'ENOENT') {
          lastKnownLeases.delete(cachedName)
        } else {
          retained.push(cached)
        }
      }
    }
    return { leases: retained, waiters: [], indeterminate: true }
  }
  const presentNames = new Set(entries)
  for (const cachedName of lastKnownLeases.keys()) {
    if (!presentNames.has(cachedName)) {
      lastKnownLeases.delete(cachedName)
    }
  }
  for (const suspectedName of staleSuspectedSince.keys()) {
    if (!presentNames.has(suspectedName)) {
      staleSuspectedSince.delete(suspectedName)
    }
  }
  const leases = []
  const waiters = []
  let indeterminate = false
  const recycledPidCeilingMs = Math.max(staleMs * 30, MIN_RECYCLED_PID_CEILING_MS)
  const unverifiedOrphanCeilingMs = Math.max(
    recycledPidCeilingMs * 4,
    MIN_UNVERIFIED_ORPHAN_CHILD_CEILING_MS
  )

  const retainKnownLeaseIfAlive = (name) => {
    const cached = lastKnownLeases.get(name)
    if (!cached) {
      return
    }
    if (isLeaseRecordAlive(cached)) {
      leases.push(cached)
    } else {
      lastKnownLeases.delete(name)
    }
  }

  for (const name of entries) {
    const filePath = join(leaseDir, name)
    if (releasedPendingUnlinkPaths.has(filePath)) {
      if (tryUnlinkSync(filePath)) {
        releasedPendingUnlinkPaths.delete(filePath)
        onReleasedPathUnlinked(filePath)
      }
      continue
    }
    if (TMP_NAME_RE.test(name)) {
      try {
        if (nowMs - statSync(filePath).mtimeMs > staleMs) {
          tryUnlinkSync(filePath)
        }
      } catch {
        // Ignore racing temp file.
      }
      continue
    }
    const isLease = LEASE_NAME_RE.test(name)
    if (!isLease && !WAITER_NAME_RE.test(name)) {
      continue
    }
    let fileStat
    try {
      fileStat = statSync(filePath)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        indeterminate = true
        if (isLease) {
          retainKnownLeaseIfAlive(name)
        }
      } else {
        lastKnownLeases.delete(name)
        staleSuspectedSince.delete(name)
      }
      continue
    }
    let raw
    try {
      raw = readFileSync(filePath, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // Never delete an unreadable active lease/waiter on EBUSY/EPERM/EACCES; preserve known reservation.
        indeterminate = true
        if (isLease) {
          retainKnownLeaseIfAlive(name)
        }
      } else {
        lastKnownLeases.delete(name)
        staleSuspectedSince.delete(name)
      }
      continue
    }
    let record
    try {
      record = JSON.parse(raw)
    } catch {
      if (nowMs - fileStat.mtimeMs > staleMs) {
        tryUnlinkSync(filePath)
        lastKnownLeases.delete(name)
        staleSuspectedSince.delete(name)
      } else {
        indeterminate = true
        if (isLease) {
          retainKnownLeaseIfAlive(name)
        }
      }
      continue
    }
    if (!isValidLeaseRecord(record)) {
      // Ignore files that do not match our schema instead of deleting foreign records.
      continue
    }
    const lastSeenMs = Math.max(record.startedAtMs, fileStat.mtimeMs)
    if (isLease) {
      const parentAlive = isProcessAlive(record.pid)
      const childAlive = isTrackedChildAlive(record)
      const childIdentityVerified =
        childAlive &&
        typeof record.childStartTicks === 'string' &&
        readProcessStartTicks(record.childPid) === record.childStartTicks
      if (!parentAlive && !childAlive) {
        tryUnlinkSync(filePath)
        lastKnownLeases.delete(name)
        staleSuspectedSince.delete(name)
        continue
      }
      // Surviving verified compiler children cannot heartbeat after wrapper SIGKILL; bound unverified/wrapper-only PIDs against PID reuse.
      const overWrapperCeiling =
        parentAlive && !childAlive && nowMs - lastSeenMs > recycledPidCeilingMs
      const overUnverifiedOrphanCeiling =
        !parentAlive &&
        childAlive &&
        !childIdentityVerified &&
        nowMs - lastSeenMs > unverifiedOrphanCeilingMs
      if (overWrapperCeiling || overUnverifiedOrphanCeiling) {
        const suspected = staleSuspectedSince.get(name)
        if (!suspected || suspected.observedMtimeMs !== fileStat.mtimeMs) {
          staleSuspectedSince.set(name, { seenAtMs: nowMs, observedMtimeMs: fileStat.mtimeMs })
        } else if (nowMs - suspected.seenAtMs >= staleMs) {
          tryUnlinkSync(filePath)
          lastKnownLeases.delete(name)
          staleSuspectedSince.delete(name)
          continue
        }
      } else {
        staleSuspectedSince.delete(name)
      }
      const entry = { name, filePath, ...record }
      lastKnownLeases.set(name, entry)
      leases.push(entry)
      continue
    }
    if (nowMs - lastSeenMs > staleMs || !isProcessAlive(record.pid)) {
      tryUnlinkSync(filePath)
      continue
    }
    waiters.push({ name, filePath, ...record })
  }
  return { leases, waiters, indeterminate }
}

export function leasesAllowAdmission(leases, heapGib, budgetGib) {
  if (leases.length === 0) {
    return true
  }
  // An oversized active lease requires exclusive host execution.
  if (leases.some((lease) => lease.heapGib > lease.budgetGib)) {
    return false
  }
  const usedGib = leases.reduce((sum, lease) => sum + lease.heapGib, 0)
  const effectiveBudget = Math.min(budgetGib, ...leases.map((lease) => lease.budgetGib))
  return usedGib + heapGib <= effectiveBudget
}

export function earlierWaitersBlockAdmission(leases, waiters, waiterName, heapGib, budgetGib) {
  const earlierWaiters = waiters.filter((waiter) => waiterName === null || waiter.name < waiterName)
  if (earlierWaiters.length === 0) {
    return false
  }
  // Respect older oversized waiters so smaller/higher-budget arrivals never starve them.
  if (earlierWaiters.some((waiter) => waiter.heapGib > waiter.budgetGib)) {
    return true
  }
  const usedGib = leases.reduce((sum, lease) => sum + lease.heapGib, 0)
  const earlierWaitersGib = earlierWaiters.reduce((sum, waiter) => sum + waiter.heapGib, 0)
  const effectiveBudget = Math.min(
    budgetGib,
    ...leases.map((lease) => lease.budgetGib),
    ...earlierWaiters.map((waiter) => waiter.budgetGib)
  )
  return usedGib + earlierWaitersGib + heapGib > effectiveBudget
}

export function leasesValidAfterClaim(leases) {
  if (leases.length <= 1) {
    return true
  }
  if (leases.some((lease) => lease.heapGib > lease.budgetGib)) {
    return false
  }
  const totalGib = leases.reduce((sum, lease) => sum + lease.heapGib, 0)
  const minBudget = Math.min(...leases.map((lease) => lease.budgetGib))
  return totalGib <= minBudget
}
