import { rm, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsComSpec } from '@orca/process-host/windows-system-binary'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchFolderName
} from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import {
  containsGitDirectory,
  measureTreeBytes,
  resolveContainedDirectory,
  safeLstat,
  safeReaddir,
  safeRealpath
} from './app-storage-tree'

const DAY_MS = 24 * 60 * 60 * 1000
export const SCRATCH_RETENTION_MS = 7 * DAY_MS
export const CRASH_DUMP_RETENTION_MS = 3 * DAY_MS
export const ROTATED_LOG_RETENTION_MS = 3 * DAY_MS
export const MAX_COOKIE_DIAG_LOG_BYTES = 5 * 1024 * 1024
export const PNPM_STORE_PRUNE_INTERVAL_MS = DAY_MS
const PNPM_PRUNE_TIMEOUT_MS = 60_000
const ROTATED_LOG_NAME_RE = /\.(?:ndjson|log)\.[0-9]+$|\.log\.old$/i

export type AppStorageSweepResult = {
  removed: number
  freedBytes: number
}

export type AppStorageSweepOptions = {
  userDataPath: string
  /** Active/retained chat session IDs; pass `null` when unavailable to fail closed on `chat-scratch`. */
  activeSessionIds: ReadonlySet<string> | null
  now?: number
  prunePnpmStore?: boolean
  signal?: AbortSignal
}

async function sweepOrphanedScratch(
  realRoot: string,
  activeSessionIds: ReadonlySet<string> | null,
  now: number,
  signal?: AbortSignal
): Promise<AppStorageSweepResult> {
  if (activeSessionIds === null || signal?.aborted) {
    return { removed: 0, freedBytes: 0 }
  }
  const scratchRoot = await resolveContainedDirectory(realRoot, ['chat-scratch'])
  if (!scratchRoot) {
    return { removed: 0, freedBytes: 0 }
  }
  const entries = await safeReaddir(scratchRoot)
  if (!entries) {
    return { removed: 0, freedBytes: 0 }
  }
  const activeFolders = new Set<string>()
  for (const sessionId of activeSessionIds) {
    activeFolders.add(nativeChatScratchFolderName(sessionId))
  }
  let removed = 0
  let freedBytes = 0
  const cutoff = now - SCRATCH_RETENTION_MS
  for (const entry of entries) {
    if (signal?.aborted) {
      break
    }
    if (!isNativeChatScratchFolderName(entry.name) || activeFolders.has(entry.name)) {
      continue
    }
    const folderPath = join(scratchRoot, entry.name)
    const stat = await safeLstat(folderPath)
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory() || stat.mtimeMs > cutoff) {
      continue
    }
    if (await containsGitDirectory(folderPath, signal)) {
      continue
    }
    const size = await measureTreeBytes(folderPath, signal)
    if (signal?.aborted) {
      break
    }
    try {
      await rm(folderPath, { recursive: true, force: true })
      removed += 1
      freedBytes += size
    } catch {
      // Skip folders locked by another process.
    }
  }
  return { removed, freedBytes }
}

async function sweepAgedFiles(
  realRoot: string,
  segments: readonly string[],
  matches: (name: string) => boolean,
  cutoffMs: number,
  signal?: AbortSignal
): Promise<AppStorageSweepResult> {
  const dirPath = await resolveContainedDirectory(realRoot, segments)
  if (!dirPath) {
    return { removed: 0, freedBytes: 0 }
  }
  const entries = await safeReaddir(dirPath)
  if (!entries) {
    return { removed: 0, freedBytes: 0 }
  }
  let removed = 0
  let freedBytes = 0
  for (const entry of entries) {
    if (signal?.aborted) {
      break
    }
    if (!matches(entry.name)) {
      continue
    }
    const filePath = join(dirPath, entry.name)
    const stat = await safeLstat(filePath)
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.mtimeMs > cutoffMs) {
      continue
    }
    try {
      await rm(filePath, { force: true })
      removed += 1
      freedBytes += stat.size
    } catch {
      // Ignore files held open by OS/logger.
    }
  }
  return { removed, freedBytes }
}

async function trimOversizedCookieDiagLog(
  realRoot: string,
  signal?: AbortSignal
): Promise<AppStorageSweepResult> {
  if (signal?.aborted) {
    return { removed: 0, freedBytes: 0 }
  }
  const diagPath = join(realRoot, 'cookie-import-diag.log')
  const stat = await safeLstat(diagPath)
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size <= MAX_COOKIE_DIAG_LOG_BYTES) {
    return { removed: 0, freedBytes: 0 }
  }
  try {
    await truncate(diagPath, 0)
    return { removed: 1, freedBytes: stat.size }
  } catch {
    return { removed: 0, freedBytes: 0 }
  }
}

async function pruneAgentPnpmStore(
  realRoot: string,
  signal?: AbortSignal
): Promise<AppStorageSweepResult> {
  if (signal?.aborted) {
    return { removed: 0, freedBytes: 0 }
  }
  const storeDir = await resolveContainedDirectory(realRoot, ['agent-dependency-cache', 'pnpm'])
  if (!storeDir) {
    return { removed: 0, freedBytes: 0 }
  }
  const before = await measureTreeBytes(storeDir, signal)
  if (signal?.aborted || before === 0) {
    return { removed: 0, freedBytes: 0 }
  }
  const isWin = process.platform === 'win32'
  const program = isWin ? windowsComSpec() : 'pnpm'
  const args = isWin ? ['/d', '/s', '/c', 'pnpm.cmd store prune'] : ['store', 'prune']
  try {
    await runProcess({
      program,
      args,
      timeoutMs: PNPM_PRUNE_TIMEOUT_MS,
      signal,
      env: { ...process.env, npm_config_store_dir: storeDir }
    })
  } catch {
    return { removed: 0, freedBytes: 0 }
  }
  const after = await measureTreeBytes(storeDir, signal)
  const reclaimed = Math.max(0, before - after)
  return reclaimed > 0 ? { removed: 1, freedBytes: reclaimed } : { removed: 0, freedBytes: 0 }
}

/** Reclaims strictly disposable app data: aged orphaned non-git scratch, crash dumps, rotated logs, and unused pnpm store entries. */
export async function sweepDisposableAppStorage(
  options: AppStorageSweepOptions
): Promise<AppStorageSweepResult> {
  const realRoot = await safeRealpath(options.userDataPath)
  if (!realRoot) {
    return { removed: 0, freedBytes: 0 }
  }
  const now = options.now ?? Date.now()
  const { activeSessionIds, signal } = options
  const parts = [
    await sweepOrphanedScratch(realRoot, activeSessionIds, now, signal),
    await sweepAgedFiles(
      realRoot,
      ['Crashpad', 'completed'],
      (name) => name.toLowerCase().endsWith('.dmp'),
      now - CRASH_DUMP_RETENTION_MS,
      signal
    ),
    await sweepAgedFiles(
      realRoot,
      ['Crashpad', 'pending'],
      (name) => name.toLowerCase().endsWith('.dmp'),
      now - CRASH_DUMP_RETENTION_MS,
      signal
    ),
    await sweepAgedFiles(
      realRoot,
      ['logs'],
      (name) => ROTATED_LOG_NAME_RE.test(name),
      now - ROTATED_LOG_RETENTION_MS,
      signal
    ),
    await trimOversizedCookieDiagLog(realRoot, signal)
  ]
  if (options.prunePnpmStore) {
    parts.push(await pruneAgentPnpmStore(realRoot, signal))
  }
  return parts.reduce(
    (acc, part) => ({
      removed: acc.removed + part.removed,
      freedBytes: acc.freedBytes + part.freedBytes
    }),
    { removed: 0, freedBytes: 0 }
  )
}
