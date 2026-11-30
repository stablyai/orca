/** Kernel-released SQLite exclusive lock for the single runtime/daemon owner per profile. */
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import {
  compareOrcadProcessIdentity,
  readOrcadProcessIncarnation,
  readOrcadProcessStartedAtMs,
  type OrcadProcessIdentityVerdict,
  type OrcadProcessIncarnation
} from '../../orcad/instance-lock/orcad-process-start-time'
import { isProcessAlive } from '../../daemon/endpoint/identity/daemon-process-inspection'
import { instanceLockWaitBudgetMs } from '../../orcad/instance-lock/orcad-instance-lock-wait'
import {
  writeStartupDiagnosticLine,
  type StartupDiagnosticSink
} from '../diagnostics/startup-diagnostics'
import {
  abortableSleep,
  canReapWedgedBackendHolder,
  formatRuntimeOwnerHeldMessage,
  readRuntimeOwnerBootId,
  readRuntimeOwnerRecord,
  reapWedgedBackendHolder,
  removeRuntimeOwnerRecordIfOwnedSync,
  RUNTIME_OWNER_RECORD_FILE,
  writeRuntimeOwnerRecord,
  type RuntimeOwnerRecord,
  type RuntimeOwnerRole
} from './runtime-owner-record'
import {
  isSqliteBusyError,
  openRuntimeOwnerLock,
  statOptionalBigInt,
  type OpenedOwnerLock
} from './runtime-owner-sqlite-handle'

export {
  readRuntimeOwnerRecord,
  RUNTIME_OWNER_RECORD_FILE,
  type RuntimeOwnerRecord,
  type RuntimeOwnerRole
}

export const RUNTIME_OWNER_LOCK_FILE = 'runtime-owner.sqlite'

const DEFAULT_WAIT_POLL_MS = 250
const DEFAULT_WATCHDOG_INTERVAL_MS = 5_000
const DEFAULT_REAP_EXIT_WAIT_MS = 5_000

export type RuntimeOwnerLock = {
  readonly path: string
  readonly recordPath: string
  readonly record: RuntimeOwnerRecord
  release(): void
}

export type RuntimeOwnerLockResult =
  | { state: 'acquired'; lock: RuntimeOwnerLock }
  | { state: 'blocked'; code: 'held' | 'failed'; message: string }

export type AcquireRuntimeOwnerLockOptions = {
  role?: RuntimeOwnerRole
  onExclusivityLost?: () => void
  waitBudgetMs?: number
  pollIntervalMs?: number
  watchdogIntervalMs?: number
  reapExitWaitMs?: number
  signal?: AbortSignal
  write?: StartupDiagnosticSink
  identity?: () => string
  processIsAlive?: (pid: number) => boolean
  startedAtMs?: (pid: number) => number | null
  incarnation?: (pid: number) => OrcadProcessIncarnation | null
  ownerUid?: (pid: number) => number | null
  holderIdentity?: (record: RuntimeOwnerRecord) => OrcadProcessIdentityVerdict
  killProcess?: (pid: number, signal: NodeJS.Signals) => void
  bootId?: () => string | null | Promise<string | null>
  bootStartedAtMs?: () => number
  platform?: NodeJS.Platform
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

function defaultIdentity(): string {
  return process.platform === 'win32'
    ? (os.userInfo().username ?? 'unknown')
    : String(process.getuid?.() ?? 'unknown')
}

function errorDetail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export async function acquireRuntimeOwnerLock(
  userDataPath: string,
  options: AcquireRuntimeOwnerLockOptions = {}
): Promise<RuntimeOwnerLockResult> {
  const role = options.role ?? 'main'
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => abortableSleep(ms, options.signal))
  const currentIdentity = (options.identity ?? defaultIdentity)()
  const currentBootId = await (options.bootId ?? readRuntimeOwnerBootId)()
  const isAlive = options.processIsAlive ?? isProcessAlive
  const readStartedAt = options.startedAtMs ?? readOrcadProcessStartedAtMs
  const readIncarnation = options.incarnation ?? readOrcadProcessIncarnation
  const holderIdentity =
    options.holderIdentity ??
    ((holder: RuntimeOwnerRecord) =>
      compareOrcadProcessIdentity(holder.pid, holder, {
        startedAtMs: readStartedAt,
        incarnation: readIncarnation,
        ownerUid: options.ownerUid,
        platform
      }))
  const killProcess = options.killProcess ?? ((pid, signal) => process.kill(pid, signal))
  const bootStartedAtMs = (options.bootStartedAtMs ?? (() => Date.now() - os.uptime() * 1000))()

  const lockPath = join(userDataPath, RUNTIME_OWNER_LOCK_FILE)
  const recordPath = join(userDataPath, RUNTIME_OWNER_RECORD_FILE)
  const waitBudgetMs = options.waitBudgetMs ?? instanceLockWaitBudgetMs(platform)
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_WAIT_POLL_MS
  const deadline = now() + waitBudgetMs

  let opened: OpenedOwnerLock | null = null
  let lastBusy = false
  let lastReplaced = false

  while (!options.signal?.aborted) {
    try {
      const candidate = await openRuntimeOwnerLock(userDataPath, lockPath)
      if (candidate.replacedDuringAcquire) {
        try {
          candidate.db.close()
        } catch {
          // Best-effort close of lock on unlinked inode before retrying.
        }
        lastReplaced = true
        if (now() >= deadline) {
          break
        }
        await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - now())))
        continue
      }
      opened = candidate
      break
    } catch (cause) {
      if (!isSqliteBusyError(cause)) {
        const message = `Could not acquire the runtime owner lock at ${lockPath}: ${errorDetail(cause)}`
        writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
        return { state: 'blocked', code: 'failed', message }
      }
      lastBusy = true
      if (now() >= deadline) {
        break
      }
      await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - now())))
    }
  }

  if (!opened && options.signal?.aborted) {
    const message = 'Runtime owner lock acquisition was aborted.'
    writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
    return { state: 'blocked', code: 'failed', message }
  }

  if (!opened && lastBusy) {
    const holder = await readRuntimeOwnerRecord(recordPath)
    if (
      holder &&
      (await canReapWedgedBackendHolder(holder, userDataPath, {
        platform,
        currentIdentity,
        currentBootId,
        isAlive,
        holderIdentity,
        bootStartedAtMs
      }))
    ) {
      const reaped = await reapWedgedBackendHolder(holder, {
        killProcess,
        isAlive,
        holderIdentity,
        waitMs: options.reapExitWaitMs ?? DEFAULT_REAP_EXIT_WAIT_MS,
        now,
        sleep,
        signal: options.signal
      })
      if (reaped && !options.signal?.aborted) {
        try {
          const candidate = await openRuntimeOwnerLock(userDataPath, lockPath)
          if (candidate.replacedDuringAcquire) {
            try {
              candidate.db.close()
            } catch {
              // Best-effort close of lock on unlinked inode.
            }
            lastReplaced = true
          } else {
            opened = candidate
          }
        } catch (cause) {
          if (!isSqliteBusyError(cause)) {
            const message = `Could not acquire the runtime owner lock at ${lockPath} after reaping pid ${holder.pid}: ${errorDetail(cause)}`
            writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
            return { state: 'blocked', code: 'failed', message }
          }
        }
      }
    }
  }

  if (!opened) {
    if (lastReplaced && !lastBusy) {
      const message = `Runtime owner lock at ${lockPath} was repeatedly replaced during acquisition.`
      writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
      return { state: 'blocked', code: 'failed', message }
    }
    const message = formatRuntimeOwnerHeldMessage(
      userDataPath,
      await readRuntimeOwnerRecord(recordPath)
    )
    writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
    return { state: 'blocked', code: 'held', message }
  }

  const incarnation = readIncarnation(process.pid)
  const record: RuntimeOwnerRecord = {
    pid: process.pid,
    startedAtMs: readStartedAt(process.pid),
    ...(currentBootId ? { bootId: currentBootId } : {}),
    ...incarnation,
    identity: currentIdentity,
    role,
    profilePath: userDataPath,
    acquiredAt: new Date(now()).toISOString(),
    nonce: randomUUID()
  }
  try {
    await writeRuntimeOwnerRecord(recordPath, record)
  } catch (cause) {
    try {
      opened.db.close()
    } catch {
      // Preserve write failure.
    }
    const message = `Could not write the runtime owner record at ${recordPath}: ${errorDetail(cause)}`
    writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
    return { state: 'blocked', code: 'failed', message }
  }

  let released = false
  let lostNotified = false
  const notifyLost = (): void => {
    if (released || lostNotified) {
      return
    }
    lostNotified = true
    console.error(
      `[runtime-owner] Ownership lock at ${lockPath} was deleted or replaced. Disconnecting this runtime.`
    )
    options.onExclusivityLost?.()
  }

  // Closing another descriptor for this inode releases SQLite's POSIX locks; stat by path only.
  const watchdogIntervalMs = options.watchdogIntervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS
  let checking = false
  const watchdog = setInterval(() => {
    if (checking || released || lostNotified) {
      return
    }
    checking = true
    void statOptionalBigInt(lockPath)
      .then((current) => {
        if (
          current === undefined ||
          current.dev !== opened.identity.dev ||
          current.ino !== opened.identity.ino
        ) {
          clearInterval(watchdog)
          notifyLost()
        }
      })
      .catch(() => {
        // Transient stat errors do not prove replacement; retry on the next tick.
      })
      .finally(() => {
        checking = false
      })
  }, watchdogIntervalMs)
  watchdog.unref()

  const lock: RuntimeOwnerLock = {
    path: lockPath,
    recordPath,
    record,
    release: () => {
      if (released) {
        return
      }
      released = true
      process.off('exit', onProcessExit)
      clearInterval(watchdog)
      removeRuntimeOwnerRecordIfOwnedSync(recordPath, record.nonce)
      try {
        opened.db.close()
      } catch {
        // Already closed.
      }
    }
  }
  const onProcessExit = (): void => {
    lock.release()
  }
  process.once('exit', onProcessExit)
  return { state: 'acquired', lock }
}
