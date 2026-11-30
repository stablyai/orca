/** Holder metadata and identity-checked reap for a wedged backend runtime-owner lock. */
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import type { OrcadProcessIdentityVerdict } from '../../orcad/instance-lock/orcad-process-start-time'

export const RUNTIME_OWNER_RECORD_FILE = 'runtime-owner.json'

const DEFAULT_REAP_EXIT_POLL_MS = 50
// Tolerate small wall-clock jitter when checking whether a holder started before this boot.
const BOOT_TIME_SKEW_MS = 10_000

export type RuntimeOwnerRole = 'main' | 'backend'

export type RuntimeOwnerRecord = {
  pid: number
  startedAtMs: number | null
  linuxStartTicks?: string
  bootId?: string
  identity: string
  role: RuntimeOwnerRole
  profilePath: string
  acquiredAt: string
  nonce: string
}

function sameProfilePath(left: string, right: string, platform: NodeJS.Platform): boolean {
  const normalizedLeft = resolve(left)
  const normalizedRight = resolve(right)
  return platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}

export function readRuntimeOwnerRecord(recordPath: string): RuntimeOwnerRecord | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(recordPath, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) {
      return null
    }
    const read = (key: string): unknown => Reflect.get(parsed, key)
    const pid = read('pid')
    const startedAtMs = read('startedAtMs')
    const linuxStartTicks = read('linuxStartTicks')
    const bootId = read('bootId')
    const identity = read('identity')
    const role = read('role')
    const profilePath = read('profilePath')
    const acquiredAt = read('acquiredAt')
    const nonce = read('nonce')
    if (
      typeof pid !== 'number' ||
      !Number.isInteger(pid) ||
      pid <= 0 ||
      (startedAtMs !== null && typeof startedAtMs !== 'number') ||
      typeof identity !== 'string' ||
      (role !== 'main' && role !== 'backend') ||
      typeof profilePath !== 'string' ||
      typeof acquiredAt !== 'string' ||
      typeof nonce !== 'string'
    ) {
      return null
    }
    return {
      pid,
      startedAtMs,
      ...(typeof linuxStartTicks === 'string' ? { linuxStartTicks } : {}),
      ...(typeof bootId === 'string' ? { bootId } : {}),
      identity,
      role,
      profilePath,
      acquiredAt,
      nonce
    }
  } catch {
    return null
  }
}

export function writeRuntimeOwnerRecord(recordPath: string, record: RuntimeOwnerRecord): void {
  const staged = `${recordPath}.staged-${process.pid}-${record.nonce}`
  try {
    writeFileSync(staged, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    renameSync(staged, recordPath)
  } finally {
    try {
      unlinkSync(staged)
    } catch {
      // Rename succeeded or staging failed before creation.
    }
  }
}

export function canReapWedgedBackendHolder(
  record: RuntimeOwnerRecord | null,
  userDataPath: string,
  options: {
    platform: NodeJS.Platform
    isAlive: (pid: number) => boolean
    holderIdentity: (record: RuntimeOwnerRecord) => OrcadProcessIdentityVerdict
    bootStartedAtMs: number
  }
): record is RuntimeOwnerRecord {
  if (!record || record.role !== 'backend') {
    return false
  }
  if (!sameProfilePath(record.profilePath, userDataPath, options.platform)) {
    return false
  }
  if (record.pid === process.pid || !options.isAlive(record.pid)) {
    return false
  }
  // Pre-boot records can name a recycled PID from a previous boot; never signal them.
  if (
    record.startedAtMs !== null &&
    record.startedAtMs < options.bootStartedAtMs - BOOT_TIME_SKEW_MS
  ) {
    return false
  }
  return options.holderIdentity(record) === 'matches'
}

export async function reapWedgedBackendHolder(
  record: RuntimeOwnerRecord,
  options: {
    killProcess: (pid: number, signal: NodeJS.Signals) => void
    isAlive: (pid: number) => boolean
    waitMs: number
    now: () => number
    sleep: (ms: number) => Promise<void>
  }
): Promise<boolean> {
  console.warn(
    `[runtime-owner] Wedged backend holder pid=${record.pid} still owns ${record.profilePath}; sending SIGKILL.`
  )
  try {
    options.killProcess(record.pid, 'SIGKILL')
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== 'ESRCH') {
      console.warn(`[runtime-owner] SIGKILL of pid=${record.pid} failed:`, error)
      return false
    }
  }
  const deadline = options.now() + options.waitMs
  while (options.isAlive(record.pid)) {
    if (options.now() >= deadline) {
      return false
    }
    await options.sleep(DEFAULT_REAP_EXIT_POLL_MS)
  }
  return true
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
