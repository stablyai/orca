import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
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

const DEFAULT_POLL_MS = 250
const DEFAULT_STALE_MS = 60_000
const MAX_TRANSIENT_FS_RETRIES = 8
const UNLINK_RETRY_DELAYS_MS = [20, 40, 80, 160, 320]
const activeLeasePaths = new Set()
let cleanupHandlersRegistered = false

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

const DEFAULT_LEASE_DIR = join(tmpdir(), `orca-typecheck-leases-${resolveUserLeaseKey()}`)

function isTransientLockError(error) {
  const code = error?.code
  if (code === 'EBUSY') {
    return true
  }
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')
}

function tryUnlinkSync(filePath) {
  try {
    unlinkSync(filePath)
    return true
  } catch (error) {
    return error?.code === 'ENOENT'
  }
}

function scheduleUnlinkRetry(filePath, attempt = 0) {
  if (tryUnlinkSync(filePath)) {
    untrackActivePath(filePath)
    return
  }
  if (attempt >= UNLINK_RETRY_DELAYS_MS.length) {
    untrackActivePath(filePath)
    return
  }
  const timer = setTimeout(
    () => scheduleUnlinkRetry(filePath, attempt + 1),
    UNLINK_RETRY_DELAYS_MS[attempt]
  )
  timer.unref?.()
}

function removeTrackedFile(filePath) {
  if (tryUnlinkSync(filePath)) {
    untrackActivePath(filePath)
    return
  }
  scheduleUnlinkRetry(filePath)
}

function cleanupAllActiveLeases() {
  for (const leasePath of activeLeasePaths) {
    tryUnlinkSync(leasePath)
  }
  activeLeasePaths.clear()
}

function onExit() {
  cleanupAllActiveLeases()
}

function handleTerminationSignal(signal) {
  cleanupAllActiveLeases()
  detachCleanupHandlers()
  if (process.listenerCount(signal) > 0) {
    return
  }
  if (process.platform === 'win32') {
    process.exit(signal === 'SIGINT' ? 130 : 143)
  }
  process.kill(process.pid, signal)
}

const onSigint = () => handleTerminationSignal('SIGINT')
const onSigterm = () => handleTerminationSignal('SIGTERM')

function attachCleanupHandlers() {
  if (cleanupHandlersRegistered) {
    return
  }
  cleanupHandlersRegistered = true
  process.once('exit', onExit)
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
}

function detachCleanupHandlers() {
  if (!cleanupHandlersRegistered) {
    return
  }
  cleanupHandlersRegistered = false
  process.off('exit', onExit)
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
  if (activeLeasePaths.size === 0) {
    detachCleanupHandlers()
  }
}

function isProcessAlive(pid) {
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

function writeAtomicRecord(leaseDir, finalName, payload) {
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

function scanLeaseDir(leaseDir, nowMs, staleMs) {
  let entries
  try {
    entries = readdirSync(leaseDir)
  } catch (error) {
    return { leases: [], waiters: [], indeterminate: error?.code !== 'ENOENT' }
  }
  const leases = []
  const waiters = []
  let indeterminate = false
  for (const name of entries) {
    const filePath = join(leaseDir, name)
    if (name.endsWith('.tmp')) {
      try {
        if (nowMs - statSync(filePath).mtimeMs > staleMs) {
          tryUnlinkSync(filePath)
        }
      } catch {
        // Ignore racing temp file.
      }
      continue
    }
    const isLease = name.endsWith('.json')
    if (!isLease && !name.endsWith('.wait')) {
      continue
    }
    let fileStat
    try {
      fileStat = statSync(filePath)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        indeterminate = true
      }
      continue
    }
    let record
    try {
      record = JSON.parse(readFileSync(filePath, 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') {
        continue
      }
      // Never unlink fresh files on transient EBUSY/EPERM/rename contention; mark scan busy instead.
      if (nowMs - fileStat.mtimeMs > staleMs) {
        tryUnlinkSync(filePath)
      } else {
        indeterminate = true
      }
      continue
    }
    const lastSeenMs = Math.max(record?.startedAtMs ?? 0, fileStat.mtimeMs)
    const valid =
      record &&
      typeof record.heapGib === 'number' &&
      record.heapGib > 0 &&
      typeof record.startedAtMs === 'number'
    if (!valid || nowMs - lastSeenMs > staleMs || !isProcessAlive(record.pid)) {
      tryUnlinkSync(filePath)
      continue
    }
    ;(isLease ? leases : waiters).push({ name, filePath, ...record })
  }
  return { leases, waiters, indeterminate }
}

function startHeartbeat(getFilePath, staleMs) {
  const intervalMs = Math.max(50, Math.floor(staleMs / 4))
  const timer = setInterval(() => {
    const target = getFilePath()
    if (!target) {
      return
    }
    const now = new Date()
    try {
      utimesSync(target, now, now)
    } catch {
      // Ignore transient FS errors; next heartbeat retries.
    }
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function unlinkBackingOffClaim(filePath) {
  if (tryUnlinkSync(filePath)) {
    return
  }
  for (const waitMs of UNLINK_RETRY_DELAYS_MS) {
    await delay(waitMs)
    if (tryUnlinkSync(filePath)) {
      return
    }
  }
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
  staleMs = DEFAULT_STALE_MS
}) {
  if (!Number.isFinite(heapGib) || heapGib <= 0 || !Number.isFinite(budgetGib) || budgetGib <= 0) {
    return () => {}
  }
  try {
    mkdirSync(leaseDir, { recursive: true, mode: 0o700 })
  } catch {
    return () => {}
  }

  let waiterName = null
  let waiterPath = null
  let leasePath = null
  let scanTransientErrors = 0
  let writeTransientErrors = 0
  const stopHeartbeat = startHeartbeat(() => leasePath ?? waiterPath, staleMs)
  const removeWaiter = () => {
    if (!waiterPath) {
      return
    }
    const target = waiterPath
    waiterPath = null
    removeTrackedFile(target)
  }
  const failOpen = () => {
    removeWaiter()
    stopHeartbeat()
    return () => {}
  }

  try {
    for (;;) {
      const scan = scanLeaseDir(leaseDir, Date.now(), staleMs)
      if (scan.indeterminate) {
        if (++scanTransientErrors >= MAX_TRANSIENT_FS_RETRIES) {
          return failOpen()
        }
        await delay(pollMs)
        continue
      }
      const usedGib = scan.leases.reduce((sum, lease) => sum + lease.heapGib, 0)
      const earlierWaitersGib = scan.waiters
        .filter((waiter) => waiterName === null || waiter.name < waiterName)
        .reduce((sum, waiter) => sum + waiter.heapGib, 0)
      const blockedByEarlierWaiter =
        earlierWaitersGib > 0 && usedGib + earlierWaitersGib + heapGib > budgetGib

      if (!blockedByEarlierWaiter && (usedGib === 0 || usedGib + heapGib <= budgetGib)) {
        const claimMs = Date.now()
        const name = `${String(claimMs).padStart(15, '0')}-${process.pid}-${randomUUID().slice(0, 8)}.json`
        const written = writeAtomicRecord(leaseDir, name, {
          pid: process.pid,
          heapGib,
          startedAtMs: claimMs
        })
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
        // Re-verify after atomic rename; never exceed budget while another lease is present.
        const after = scanLeaseDir(leaseDir, Date.now(), staleMs)
        const hasSelf = after.leases.some((lease) => lease.name === name)
        const totalAfter = after.leases.reduce((sum, lease) => sum + lease.heapGib, 0)
        if (
          !after.indeterminate &&
          hasSelf &&
          (totalAfter <= budgetGib || after.leases.length === 1)
        ) {
          leasePath = written.filePath
          trackActivePath(leasePath)
          removeWaiter()
          let released = false
          return () => {
            if (released) {
              return
            }
            released = true
            stopHeartbeat()
            const target = leasePath
            leasePath = null
            if (target) {
              removeTrackedFile(target)
            }
          }
        }
        await unlinkBackingOffClaim(written.filePath)
        if (after.indeterminate) {
          if (++scanTransientErrors >= MAX_TRANSIENT_FS_RETRIES) {
            return failOpen()
          }
          await delay(pollMs)
          continue
        }
      }
      scanTransientErrors = 0

      if (!waiterPath) {
        const waitMs = Date.now()
        const candidateName = `${String(waitMs).padStart(15, '0')}-${process.pid}-${randomUUID().slice(0, 8)}.wait`
        const writtenWaiter = writeAtomicRecord(leaseDir, candidateName, {
          pid: process.pid,
          heapGib,
          startedAtMs: waitMs
        })
        if (writtenWaiter.status === 'ok') {
          writeTransientErrors = 0
          waiterName = candidateName
          waiterPath = writtenWaiter.filePath
          trackActivePath(waiterPath)
        } else if (writtenWaiter.status === 'fatal') {
          return failOpen()
        } else if (
          writtenWaiter.status === 'transient' &&
          ++writeTransientErrors >= MAX_TRANSIENT_FS_RETRIES
        ) {
          return failOpen()
        }
      }
      await delay(pollMs)
    }
  } catch {
    return failOpen()
  }
}
