/** Holder metadata and identity-checked reap for a wedged backend runtime-owner lock. */
import { readFileSync, unlinkSync } from 'node:fs'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { z } from 'zod'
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

function parseRuntimeOwnerRecord(raw: string): RuntimeOwnerRecord | null {
  try {
    const schema = z.object({
      pid: z.number().int().positive(),
      startedAtMs: z.number().nullable(),
      linuxStartTicks: z.string().optional(),
      bootId: z.string().optional(),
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

function sameProfilePath(left: string, right: string, platform: NodeJS.Platform): boolean {
  const normalizedLeft = resolve(left)
  const normalizedRight = resolve(right)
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
