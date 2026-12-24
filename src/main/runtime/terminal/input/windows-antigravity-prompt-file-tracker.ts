import { lstat, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '../../../../shared/file-write/windows-transient-lock-removal'
import { daemonRuntimeDirFor } from '../../../daemon/endpoint/publication/daemon-runtime-dir'

export const WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME = 'orca-antigravity-prompts'
export const WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX = 'prompt-'
export const WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS = 60 * 60 * 1000
export const WINDOWS_ANTIGRAVITY_PROMPT_CONSUMED_GRACE_MS = 2 * 60 * 1000

const SWEEP_INTERVAL_MS = 5 * 60 * 1000
const FAILED_DELETE_RETRY_MS = 60 * 1000
const MAX_DEFERRED_DELETE_RETRIES = 15
const TRANSIENT_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])

let lastDefaultSweepAtMs: number | null = null
let defaultSweepInFlight = false
let defaultSweepTimer: ReturnType<typeof setTimeout> | null = null

export function resolveWindowsAntigravityPromptDirectories(): {
  primary: string
  legacy: string | null
} {
  const legacy = join(tmpdir(), WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME)
  if (!hasAppEnvironment()) {
    return { primary: legacy, legacy: null }
  }
  try {
    const primary = join(
      daemonRuntimeDirFor(getAppEnvironment().getPath('userData')),
      WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME
    )
    return { primary, legacy: primary === legacy ? null : legacy }
  } catch {
    return { primary: legacy, legacy: null }
  }
}

function isTransientLockError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  return code !== undefined && TRANSIENT_LOCK_CODES.has(code)
}

/** Single-file removal: Node ignores rm maxRetries without recursive: true, so retry Windows locks explicitly. */
export async function removeWindowsAntigravityPromptFile(filePath: string): Promise<boolean> {
  const maxAttempts = process.platform === 'win32' ? WINDOWS_RM_MAX_RETRIES + 1 : 1
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await rm(filePath, { force: true })
      return true
    } catch (error) {
      if (attempt + 1 >= maxAttempts || !isTransientLockError(error)) {
        return false
      }
      await delay(WINDOWS_RM_RETRY_DELAY_MS)
    }
  }
  return false
}

export async function discardWindowsAntigravityPromptFile(filePath: string): Promise<void> {
  await removeWindowsAntigravityPromptFile(filePath)
}

export function scheduleWindowsAntigravityPromptSweep(options?: {
  directories?: readonly string[]
  force?: boolean
}): void {
  if (defaultSweepInFlight) {
    return
  }
  const now = Date.now()
  const elapsed = lastDefaultSweepAtMs === null ? Infinity : now - lastDefaultSweepAtMs
  if (!options?.force && elapsed >= 0 && elapsed < SWEEP_INTERVAL_MS) {
    return
  }
  const defaultDirs = options?.directories ? null : resolveWindowsAntigravityPromptDirectories()
  const directories =
    options?.directories ??
    (defaultDirs!.legacy ? [defaultDirs!.primary, defaultDirs!.legacy] : [defaultDirs!.primary])
  if (defaultSweepTimer) {
    clearTimeout(defaultSweepTimer)
    defaultSweepTimer = null
  }
  defaultSweepInFlight = true
  lastDefaultSweepAtMs = now
  defaultSweepTimer = setTimeout(() => {
    defaultSweepTimer = null
    void runDefaultWindowsAntigravityPromptSweep(directories)
  }, 0)
  defaultSweepTimer.unref?.()
}

async function runDefaultWindowsAntigravityPromptSweep(
  directories: readonly string[]
): Promise<void> {
  try {
    const now = Date.now()
    const delays = await Promise.all(
      directories.map((directory) => sweepPromptDirectory(directory, now))
    )
    lastDefaultSweepAtMs = Date.now()
    const nextDelayMs = delays.reduce<number | null>(
      (min, delayMs) => (delayMs === null ? min : min === null ? delayMs : Math.min(min, delayMs)),
      null
    )
    if (nextDelayMs !== null) {
      defaultSweepTimer = setTimeout(() => {
        defaultSweepTimer = null
        scheduleWindowsAntigravityPromptSweep({ directories, force: true })
      }, nextDelayMs)
      defaultSweepTimer.unref?.()
    }
  } finally {
    defaultSweepInFlight = false
  }
}

export async function sweepStaleWindowsAntigravityPromptFiles(args?: {
  directory?: string
  now?: number
}): Promise<void> {
  const directory = args?.directory ?? resolveWindowsAntigravityPromptDirectories().primary
  await sweepPromptDirectory(directory, args?.now ?? Date.now())
}

async function sweepPromptDirectory(directory: string, now: number): Promise<number | null> {
  const dirInfo = await lstat(directory).catch(() => null)
  if (!dirInfo?.isDirectory()) {
    return null
  }
  const names = await readdir(directory).catch(() => null)
  if (!names) {
    return null
  }
  let earliestRemainingMs = Infinity
  await Promise.all(
    names.map(async (name) => {
      if (!name.startsWith(WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX) || !name.endsWith('.md')) {
        return
      }
      const filePath = join(directory, name)
      try {
        const info = await lstat(filePath)
        if (!info.isFile()) {
          return
        }
        const ageMs = now - info.mtimeMs
        if (ageMs > WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS) {
          if (!(await removeWindowsAntigravityPromptFile(filePath))) {
            earliestRemainingMs = Math.min(earliestRemainingMs, FAILED_DELETE_RETRY_MS)
          }
        } else {
          const remainingMs = Math.max(
            1_000,
            WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS - Math.max(0, ageMs) + 1_000
          )
          earliestRemainingMs = Math.min(earliestRemainingMs, remainingMs)
        }
      } catch {
        // Raced another cleanup pass.
      }
    })
  )
  return Number.isFinite(earliestRemainingMs) ? earliestRemainingMs : null
}

export function cancelScheduledWindowsAntigravityPromptSweep(): void {
  if (defaultSweepTimer) {
    clearTimeout(defaultSweepTimer)
    defaultSweepTimer = null
    defaultSweepInFlight = false
  }
}

export class WindowsAntigravityPromptFileTracker {
  private readonly filesByPtyId = new Map<string, Set<string>>()
  private readonly entriesByFilePath = new Map<
    string,
    { ptyId: string; timer: ReturnType<typeof setTimeout>; expiresAt: number; turnStarted: boolean }
  >()
  private readonly pendingRetryByFilePath = new Map<string, ReturnType<typeof setTimeout>>()

  constructor() {
    if (process.platform === 'win32') {
      scheduleWindowsAntigravityPromptSweep()
    }
  }

  track(ptyId: string, filePath: string | null): void {
    if (!filePath) {
      return
    }
    this.cancelRetry(filePath)
    this.untrack(filePath)
    let ptyFiles = this.filesByPtyId.get(ptyId)
    if (!ptyFiles) {
      ptyFiles = new Set<string>()
      this.filesByPtyId.set(ptyId, ptyFiles)
    }
    ptyFiles.add(filePath)
    const expiresAt = Date.now() + WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS
    this.entriesByFilePath.set(filePath, {
      ptyId,
      timer: this.armTimer(filePath, WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS),
      expiresAt,
      turnStarted: false
    })
  }

  /** Shorten retention once agy has started the turn without ever extending past the existing cap. */
  markTurnStarted(filePath: string | null, confirmed = true): void {
    const entry = confirmed && filePath ? this.entriesByFilePath.get(filePath) : undefined
    if (!entry || entry.turnStarted) {
      return
    }
    const now = Date.now()
    const nextExpiresAt = Math.min(
      entry.expiresAt,
      now + WINDOWS_ANTIGRAVITY_PROMPT_CONSUMED_GRACE_MS
    )
    clearTimeout(entry.timer)
    entry.turnStarted = true
    entry.expiresAt = nextExpiresAt
    entry.timer = this.armTimer(filePath!, Math.max(0, nextExpiresAt - now))
  }

  async discardFile(filePath: string | null): Promise<void> {
    if (!filePath) {
      return
    }
    this.untrack(filePath)
    await this.removeOrScheduleRetry(filePath, 0)
  }

  async discardForPty(ptyId: string): Promise<void> {
    const ptyFiles = this.filesByPtyId.get(ptyId)
    if (!ptyFiles || ptyFiles.size === 0) {
      return
    }
    const paths = [...ptyFiles]
    for (const filePath of paths) {
      this.untrack(filePath)
    }
    await Promise.all(paths.map((filePath) => this.removeOrScheduleRetry(filePath, 0)))
  }

  private async removeOrScheduleRetry(filePath: string, attempt: number): Promise<void> {
    this.cancelRetry(filePath)
    if (await removeWindowsAntigravityPromptFile(filePath)) {
      return
    }
    if (attempt >= MAX_DEFERRED_DELETE_RETRIES || this.entriesByFilePath.has(filePath)) {
      return
    }
    const timer = setTimeout(() => {
      this.pendingRetryByFilePath.delete(filePath)
      void this.removeOrScheduleRetry(filePath, attempt + 1)
    }, FAILED_DELETE_RETRY_MS)
    timer.unref?.()
    this.pendingRetryByFilePath.set(filePath, timer)
  }

  private cancelRetry(filePath: string): void {
    const timer = this.pendingRetryByFilePath.get(filePath)
    if (!timer) {
      return
    }
    clearTimeout(timer)
    this.pendingRetryByFilePath.delete(filePath)
  }

  private armTimer(filePath: string, delayMs: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => void this.discardFile(filePath), delayMs)
    timer.unref?.()
    return timer
  }

  private untrack(filePath: string): void {
    const entry = this.entriesByFilePath.get(filePath)
    if (!entry) {
      return
    }
    clearTimeout(entry.timer)
    this.entriesByFilePath.delete(filePath)
    const ptyFiles = this.filesByPtyId.get(entry.ptyId)
    ptyFiles?.delete(filePath)
    if (ptyFiles?.size === 0) {
      this.filesByPtyId.delete(entry.ptyId)
    }
  }
}
