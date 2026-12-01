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
  trackHeldRuntimeOwnerInode,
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
  launcherPid?: number
  waitBudgetMs?: number
  pollIntervalMs?: number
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

const errorDetail = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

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
  const matchProcessIdentity = (
    pid: number,
    recorded: Parameters<typeof compareOrcadProcessIdentity>[1]
  ): OrcadProcessIdentityVerdict =>
    compareOrcadProcessIdentity(pid, recorded, {
      startedAtMs: readStartedAt,
      incarnation: readIncarnation,
      ownerUid: options.ownerUid,
      platform
    })
  const holderIdentity =
    options.holderIdentity ??
    ((holder: RuntimeOwnerRecord) => matchProcessIdentity(holder.pid, holder))
  const launcherIdentity = (holder: RuntimeOwnerRecord): OrcadProcessIdentityVerdict =>
    holder.launcherPid === undefined
      ? 'unknown'
      : matchProcessIdentity(holder.launcherPid, {
          startedAtMs: holder.launcherStartedAtMs ?? null,
          linuxStartTicks: holder.launcherLinuxStartTicks,
          bootId: holder.bootId,
          identity: holder.identity
        })
  const killProcess = options.killProcess ?? ((pid, signal) => process.kill(pid, signal))
  const bootStartedAtMs = (options.bootStartedAtMs ?? (() => Date.now() - os.uptime() * 1000))()

  const lockPath = join(userDataPath, RUNTIME_OWNER_LOCK_FILE)
  const recordPath = join(userDataPath, RUNTIME_OWNER_RECORD_FILE)
  const waitBudgetMs = options.waitBudgetMs ?? instanceLockWaitBudgetMs(platform)
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_WAIT_POLL_MS
  const deadline = now() + waitBudgetMs
  const block = (code: 'held' | 'failed', message: string): RuntimeOwnerLockResult => {
    writeStartupDiagnosticLine(`[runtime-owner] ${message}`, options.write)
    return { state: 'blocked', code, message }
  }

  const closeDb = (db: OpenedOwnerLock['db']): void => {
    try {
      db.close()
    } catch {
      // Best-effort close.
    }
  }

  let opened: OpenedOwnerLock | null = null
  let lastBusy = false
  let lastReplaced = false

  while (!options.signal?.aborted) {
    try {
      const candidate = await openRuntimeOwnerLock(userDataPath, lockPath)
      if (candidate.replacedDuringAcquire) {
        closeDb(candidate.db)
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
        return block(
          'failed',
          `Could not acquire the runtime owner lock at ${lockPath}: ${errorDetail(cause)}`
        )
      }
      lastBusy = true
      if (now() >= deadline) {
        break
      }
      await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - now())))
    }
  }

  if (!opened && options.signal?.aborted) {
    return block('failed', 'Runtime owner lock acquisition was aborted.')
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
        launcherIdentity,
        bootStartedAtMs
      }))
    ) {
      const reapWaitMs = options.reapExitWaitMs ?? DEFAULT_REAP_EXIT_WAIT_MS
      await reapWedgedBackendHolder(holder, {
        killProcess,
        isAlive,
        holderIdentity,
        waitMs: reapWaitMs,
        now,
        sleep,
        signal: options.signal
      })
      // Retry acquisition after signaling: a zombie or closing Windows handle releases the lock even while PID lingers.
      const postReapDeadline = now() + Math.min(reapWaitMs, 1_000)
      while (!options.signal?.aborted) {
        try {
          const candidate = await openRuntimeOwnerLock(userDataPath, lockPath)
          if (candidate.replacedDuringAcquire) {
            closeDb(candidate.db)
            lastReplaced = true
          } else {
            opened = candidate
            break
          }
        } catch (cause) {
          if (!isSqliteBusyError(cause)) {
            return block(
              'failed',
              `Could not acquire the runtime owner lock at ${lockPath} after reaping pid ${holder.pid}: ${errorDetail(cause)}`
            )
          }
        }
        if (now() >= postReapDeadline) {
          break
        }
        await sleep(Math.min(50, Math.max(1, postReapDeadline - now())))
      }
    }
  }

  if (!opened) {
    if (lastReplaced && !lastBusy) {
      return block(
        'failed',
        `Runtime owner lock at ${lockPath} was repeatedly replaced during acquisition.`
      )
    }
    return block(
      'held',
      formatRuntimeOwnerHeldMessage(userDataPath, await readRuntimeOwnerRecord(recordPath))
    )
  }

  let released = false
  const untrackInode = trackHeldRuntimeOwnerInode(opened.identity)
  const cleanupOwnedLock = (nonce?: string): void => {
    untrackInode()
    if (nonce) {
      removeRuntimeOwnerRecordIfOwnedSync(recordPath, nonce)
    }
    closeDb(opened.db)
  }

  const incarnation = readIncarnation(process.pid)
  const launcherPid = options.launcherPid
  const launcherIncarnation = launcherPid !== undefined ? readIncarnation(launcherPid) : null
  const record: RuntimeOwnerRecord = {
    pid: process.pid,
    startedAtMs: readStartedAt(process.pid),
    ...(currentBootId ? { bootId: currentBootId } : {}),
    ...incarnation,
    ...(launcherPid !== undefined
      ? {
          launcherPid,
          launcherStartedAtMs: readStartedAt(launcherPid),
          ...(launcherIncarnation
            ? { launcherLinuxStartTicks: launcherIncarnation.linuxStartTicks }
            : {})
        }
      : {}),
    identity: currentIdentity,
    role,
    profilePath: userDataPath,
    acquiredAt: new Date(now()).toISOString(),
    nonce: randomUUID()
  }
  try {
    await writeRuntimeOwnerRecord(recordPath, record)
    const verified = await statOptionalBigInt(lockPath)
    if (
      verified === undefined ||
      verified.dev !== opened.identity.dev ||
      verified.ino !== opened.identity.ino
    ) {
      throw new Error('lock file was deleted or replaced before admission')
    }
  } catch (cause) {
    cleanupOwnedLock(record.nonce)
    return block(
      'failed',
      `Could not finalize the runtime owner lock at ${lockPath}: ${errorDetail(cause)}`
    )
  }

  const lock: RuntimeOwnerLock = {
    path: lockPath,
    recordPath,
    record,
    release: () => {
      if (!released) {
        released = true
        process.off('exit', onProcessExit)
        cleanupOwnedLock(record.nonce)
      }
    }
  }
  const onProcessExit = (): void => lock.release()
  process.once('exit', onProcessExit)
  return { state: 'acquired', lock }
}
