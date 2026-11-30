/** Kernel-released SQLite exclusive lock for the single runtime/daemon owner per profile. */
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, statSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import type { DatabaseSync } from 'node:sqlite'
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
  canReapWedgedBackendHolder,
  formatRuntimeOwnerHeldMessage,
  readRuntimeOwnerRecord,
  reapWedgedBackendHolder,
  RUNTIME_OWNER_RECORD_FILE,
  writeRuntimeOwnerRecord,
  type RuntimeOwnerRecord,
  type RuntimeOwnerRole
} from './runtime-owner-record'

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
  bootStartedAtMs?: () => number
  platform?: NodeJS.Platform
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

function loadDatabaseSync(): typeof DatabaseSync {
  if (typeof process.getBuiltinModule !== 'function') {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  const sqlite: unknown = process.getBuiltinModule('node:sqlite')
  if (
    typeof sqlite !== 'object' ||
    sqlite === null ||
    !('DatabaseSync' in sqlite) ||
    typeof sqlite.DatabaseSync !== 'function'
  ) {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified DatabaseSync constructor on the node:sqlite builtin module.
  return sqlite.DatabaseSync as typeof DatabaseSync
}

function defaultIdentity(): string {
  return process.platform === 'win32'
    ? (os.userInfo().username ?? 'unknown')
    : String(process.getuid?.() ?? 'unknown')
}

function isSqliteBusy(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    (('errcode' in cause && cause.errcode === 5) ||
      ('code' in cause && cause.code === 'SQLITE_BUSY') ||
      cause.message.includes('database is locked'))
  )
}

function errorDetail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

type OpenedOwnerLock = {
  db: DatabaseSync
  identity: { dev: bigint; ino: bigint }
  replacedDuringAcquire: boolean
}

/**
 * Exclusive SQLite transaction on `runtime-owner.sqlite`, which never holds data
 * and must never be unlinked: the OS releases it on any exit, SIGKILL included.
 */
function openRuntimeOwnerLock(userDataPath: string, lockPath: string): OpenedOwnerLock {
  mkdirSync(userDataPath, { recursive: true })
  let before = statSync(lockPath, { bigint: true, throwIfNoEntry: false })
  if (before === undefined) {
    closeSync(openSync(lockPath, 'a', 0o600))
    before = statSync(lockPath, { bigint: true })
  }
  const DatabaseSyncCtor = loadDatabaseSync()
  const db = new DatabaseSyncCtor(lockPath)
  try {
    db.exec('PRAGMA busy_timeout = 250; BEGIN EXCLUSIVE;')
    const identity = statSync(lockPath, { bigint: true })
    return {
      db,
      identity: { dev: identity.dev, ino: identity.ino },
      replacedDuringAcquire: before.dev !== identity.dev || before.ino !== identity.ino
    }
  } catch (cause) {
    try {
      db.close()
    } catch {
      // Preserve original acquisition error.
    }
    throw cause
  }
}

export async function acquireRuntimeOwnerLock(
  userDataPath: string,
  options: AcquireRuntimeOwnerLockOptions = {}
): Promise<RuntimeOwnerLockResult> {
  const role = options.role ?? 'main'
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms)))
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

  while (!options.signal?.aborted) {
    try {
      opened = openRuntimeOwnerLock(userDataPath, lockPath)
      break
    } catch (cause) {
      if (!isSqliteBusy(cause)) {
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
    const holder = readRuntimeOwnerRecord(recordPath)
    if (
      canReapWedgedBackendHolder(holder, userDataPath, {
        platform,
        isAlive,
        holderIdentity,
        bootStartedAtMs
      })
    ) {
      const reaped = await reapWedgedBackendHolder(holder, {
        killProcess,
        isAlive,
        waitMs: options.reapExitWaitMs ?? DEFAULT_REAP_EXIT_WAIT_MS,
        now,
        sleep
      })
      if (reaped) {
        try {
          opened = openRuntimeOwnerLock(userDataPath, lockPath)
        } catch (cause) {
          if (!isSqliteBusy(cause)) {
            const message = `Could not acquire the runtime owner lock at ${lockPath} after reaping pid ${holder.pid}: ${errorDetail(cause)}`
            writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
            return { state: 'blocked', code: 'failed', message }
          }
        }
      }
    }
  }

  if (!opened) {
    const message = formatRuntimeOwnerHeldMessage(userDataPath, readRuntimeOwnerRecord(recordPath))
    writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
    return { state: 'blocked', code: 'held', message }
  }

  const record: RuntimeOwnerRecord = {
    pid: process.pid,
    startedAtMs: readStartedAt(process.pid),
    ...readIncarnation(process.pid),
    identity: (options.identity ?? defaultIdentity)(),
    role,
    profilePath: userDataPath,
    acquiredAt: new Date(now()).toISOString(),
    nonce: randomUUID()
  }
  try {
    writeRuntimeOwnerRecord(recordPath, record)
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
  const watchdog = setInterval(() => {
    try {
      const current = statSync(lockPath, { bigint: true, throwIfNoEntry: false })
      if (
        current === undefined ||
        current.dev !== opened.identity.dev ||
        current.ino !== opened.identity.ino
      ) {
        clearInterval(watchdog)
        notifyLost()
      }
    } catch {
      // Transient stat errors do not prove replacement; retry on the next tick.
    }
  }, watchdogIntervalMs)
  watchdog.unref()

  if (opened.replacedDuringAcquire) {
    clearInterval(watchdog)
    queueMicrotask(notifyLost)
  }

  const lock: RuntimeOwnerLock = {
    path: lockPath,
    recordPath,
    record,
    release: () => {
      if (released) {
        return
      }
      released = true
      clearInterval(watchdog)
      if (readRuntimeOwnerRecord(recordPath)?.nonce === record.nonce) {
        try {
          unlinkSync(recordPath)
        } catch {
          // Best-effort cleanup of metadata sidecar; never unlink runtime-owner.sqlite.
        }
      }
      try {
        opened.db.close()
      } catch {
        // Already closed.
      }
    }
  }
  process.once('exit', () => lock.release())
  return { state: 'acquired', lock }
}
