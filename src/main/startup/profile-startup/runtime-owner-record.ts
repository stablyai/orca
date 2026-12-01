/** Holder metadata and identity-checked reap for a wedged backend runtime-owner lock. */
import { readFileSync, unlinkSync } from 'node:fs'
import { readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import type { OrcadProcessIdentityVerdict } from '../../orcad/instance-lock/orcad-process-start-time'

let cachedBootId: Promise<string | null> | undefined

/** Async boot session UUID on macOS/Linux so pre-boot records never match after reboot. */
export function readRuntimeOwnerBootId(): Promise<string | null> {
  cachedBootId ??= (async () => {
    try {
      if (process.platform === 'linux') {
        return (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim() || null
      }
      if (process.platform === 'darwin') {
        const result = await runProcess({
          program: '/usr/sbin/sysctl',
          args: ['-n', 'kern.bootsessionuuid'],
          timeoutMs: 1_000,
          maxOutputBytes: 1024
        })
        return result.code === 0 ? result.stdout.trim() || null : null
      }
    } catch {
      // Fall back to bootStartedAtMs check when boot UUID is unavailable.
    }
    return null
  })()
  return cachedBootId
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolveSleep) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolveSleep()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolveSleep()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const RUNTIME_OWNER_RECORD_FILE = 'runtime-owner.json'

const DEFAULT_REAP_EXIT_POLL_MS = 50
const DEFAULT_REAP_SIGTERM_GRACE_MS = 2_000
// Tolerate small wall-clock jitter when checking whether a holder started before this boot.
const BOOT_TIME_SKEW_MS = 10_000

export type RuntimeOwnerRole = 'main' | 'backend'

export type RuntimeOwnerRecord = {
  pid: number
  startedAtMs: number | null
  linuxStartTicks?: string
  bootId?: string
  launcherPid?: number
  launcherStartedAtMs?: number | null
  launcherLinuxStartTicks?: string
  identity: string
  role: RuntimeOwnerRole
  profilePath: string
  acquiredAt: string
  nonce: string
}

function parseRuntimeOwnerRecord(raw: string): RuntimeOwnerRecord | null {
  try {
    const schema = z.object({
      pid: z.number().int().positive(),
      startedAtMs: z.number().nullable(),
      linuxStartTicks: z.string().optional(),
      bootId: z.string().optional(),
      launcherPid: z.number().int().positive().optional(),
      launcherStartedAtMs: z.number().nullable().optional(),
      launcherLinuxStartTicks: z.string().optional(),
      identity: z.string(),
      role: z.enum(['main', 'backend']),
      profilePath: z.string(),
      acquiredAt: z.string(),
      nonce: z.string()
    })
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

async function canonicalProfilePath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

async function sameProfilePath(
  left: string,
  right: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  const [normalizedLeft, normalizedRight] = await Promise.all([
    canonicalProfilePath(left),
    canonicalProfilePath(right)
  ])
  return platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}

export async function readRuntimeOwnerRecord(
  recordPath: string
): Promise<RuntimeOwnerRecord | null> {
  try {
    return parseRuntimeOwnerRecord(await readFile(recordPath, 'utf8'))
  } catch {
    return null
  }
}

export function removeRuntimeOwnerRecordIfOwnedSync(recordPath: string, nonce: string): void {
  try {
    if (parseRuntimeOwnerRecord(readFileSync(recordPath, 'utf8'))?.nonce === nonce) {
      unlinkSync(recordPath)
    }
  } catch {
    // Best-effort cleanup of metadata sidecar; never unlink runtime-owner.sqlite.
  }
}

export async function writeRuntimeOwnerRecord(
  recordPath: string,
  record: RuntimeOwnerRecord
): Promise<void> {
  const staged = `${recordPath}.staged-${process.pid}-${record.nonce}`
  try {
    await writeFile(staged, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    await rename(staged, recordPath)
  } finally {
    try {
      await unlink(staged)
    } catch {
      // Rename succeeded or staging failed before creation.
    }
  }
}

export async function canReapWedgedBackendHolder(
  record: RuntimeOwnerRecord | null,
  userDataPath: string,
  options: {
    platform: NodeJS.Platform
    currentIdentity: string
    currentBootId: string | null
    isAlive: (pid: number) => boolean
    holderIdentity: (record: RuntimeOwnerRecord) => OrcadProcessIdentityVerdict
    launcherIdentity: (record: RuntimeOwnerRecord) => OrcadProcessIdentityVerdict
    bootStartedAtMs: number
  }
): Promise<boolean> {
  if (!record || record.role !== 'backend') {
    return false
  }
  if (record.identity !== options.currentIdentity) {
    return false
  }
  if (!(await sameProfilePath(record.profilePath, userDataPath, options.platform))) {
    return false
  }
  if (record.pid === process.pid || !options.isAlive(record.pid)) {
    return false
  }
  // Never reap a live desktop's healthy backend: require proof that its launcher has exited.
  if (record.launcherPid === undefined || record.launcherPid === process.pid) {
    return false
  }
  const launcherGone =
    !options.isAlive(record.launcherPid) || options.launcherIdentity(record) === 'differs'
  if (!launcherGone) {
    return false
  }
  // Pre-boot records can name a recycled PID from a previous boot; never signal them.
  if (record.bootId) {
    if (!options.currentBootId || record.bootId !== options.currentBootId) {
      return false
    }
  } else if (
    record.startedAtMs !== null &&
    record.startedAtMs < options.bootStartedAtMs - BOOT_TIME_SKEW_MS
  ) {
    return false
  }
  return options.holderIdentity(record) === 'matches'
}

async function waitForHolderExit(
  pid: number,
  deadline: number,
  options: {
    isAlive: (pid: number) => boolean
    now: () => number
    sleep: (ms: number) => Promise<void>
    signal?: AbortSignal
  }
): Promise<boolean> {
  while (options.isAlive(pid)) {
    if (options.signal?.aborted || options.now() >= deadline) {
      return false
    }
    await options.sleep(Math.min(DEFAULT_REAP_EXIT_POLL_MS, Math.max(1, deadline - options.now())))
  }
  return true
}

function sendReapSignal(
  record: RuntimeOwnerRecord,
  signal: 'SIGTERM' | 'SIGKILL',
  options: {
    killProcess: (pid: number, signal: NodeJS.Signals) => void
    holderIdentity: (record: RuntimeOwnerRecord) => OrcadProcessIdentityVerdict
  }
): 'sent' | 'gone' | 'refused' {
  if (options.holderIdentity(record) !== 'matches') {
    return 'refused'
  }
  try {
    options.killProcess(record.pid, signal)
    return 'sent'
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ESRCH') {
      return 'gone'
    }
    console.warn(`[runtime-owner] ${signal} of pid=${record.pid} failed:`, error)
    return 'refused'
  }
}

export async function reapWedgedBackendHolder(
  record: RuntimeOwnerRecord,
  options: {
    killProcess: (pid: number, signal: NodeJS.Signals) => void
    isAlive: (pid: number) => boolean
    holderIdentity: (record: RuntimeOwnerRecord) => OrcadProcessIdentityVerdict
    waitMs: number
    now: () => number
    sleep: (ms: number) => Promise<void>
    signal?: AbortSignal
  }
): Promise<boolean> {
  if (options.signal?.aborted) {
    return false
  }
  const totalDeadline = options.now() + options.waitMs
  const termGraceMs = Math.min(DEFAULT_REAP_SIGTERM_GRACE_MS, Math.floor(options.waitMs / 2))
  console.warn(
    `[runtime-owner] Wedged backend holder pid=${record.pid} still owns ${record.profilePath}; sending SIGTERM then SIGKILL.`
  )
  const termOutcome = sendReapSignal(record, 'SIGTERM', options)
  if (termOutcome === 'gone') {
    return true
  }
  if (termOutcome === 'refused') {
    return false
  }
  const termDeadline = Math.min(totalDeadline, options.now() + termGraceMs)
  if (await waitForHolderExit(record.pid, termDeadline, options)) {
    return true
  }
  if (options.signal?.aborted) {
    return false
  }
  const killOutcome = sendReapSignal(record, 'SIGKILL', options)
  if (killOutcome === 'gone') {
    return true
  }
  if (killOutcome === 'refused') {
    return false
  }
  return waitForHolderExit(record.pid, totalDeadline, options)
}

export function formatRuntimeOwnerHeldMessage(
  userDataPath: string,
  holder: RuntimeOwnerRecord | null
): string {
  if (holder) {
    return `Another Orca ${holder.role} runtime (pid ${holder.pid}, started ${holder.acquiredAt}) already owns ${userDataPath}. Stop that process or use a different ORCA_USER_DATA, then retry.`
  }
  return `Another Orca runtime already owns ${userDataPath}. Stop that process or use a different ORCA_USER_DATA, then retry.`
}
