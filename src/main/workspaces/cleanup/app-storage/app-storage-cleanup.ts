import { execFile } from 'node:child_process'
import { lstat, readdir, rm, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../../native-chat/conversation-files/native-chat-scratch-folder'

const execFileAsync = promisify(execFile)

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

async function safeLstat(targetPath: string) {
  try {
    return await lstat(targetPath)
  } catch {
    return null
  }
}

async function safeReaddir(dirPath: string) {
  try {
    return await readdir(dirPath, { withFileTypes: true })
  } catch {
    return null
  }
}

async function measureTreeBytes(rootPath: string, signal?: AbortSignal): Promise<number> {
  if (signal?.aborted) {
    return 0
  }
  const rootStat = await safeLstat(rootPath)
  if (!rootStat || rootStat.isSymbolicLink()) {
    return 0
  }
  if (!rootStat.isDirectory()) {
    return rootStat.size
  }
  let total = 0
  const stack: string[] = [rootPath]
  while (stack.length > 0) {
    if (signal?.aborted) {
      return total
    }
    const dir = stack.pop()
    if (!dir) {
      continue
    }
    const entries = await safeReaddir(dir)
    if (!entries) {
      continue
    }
    for (const entry of entries) {
      const childPath = join(dir, entry.name)
      const stat = await safeLstat(childPath)
      if (!stat || stat.isSymbolicLink()) {
        continue
      }
      if (stat.isDirectory()) {
        stack.push(childPath)
      } else if (stat.isFile()) {
        total += stat.size
      }
    }
  }
  return total
}

/** Checks top level and one level down so any user Git checkout inside scratch is never deleted. */
async function containsShallowGitDirectory(dirPath: string): Promise<boolean> {
  const entries = await safeReaddir(dirPath)
  if (!entries) {
    return true
  }
  for (const entry of entries) {
    if (entry.name === '.git') {
      return true
    }
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      const nested = await safeLstat(join(dirPath, entry.name, '.git'))
      if (nested) {
        return true
      }
    }
  }
  return false
}

async function sweepOrphanedScratch(
  userDataPath: string,
  activeSessionIds: ReadonlySet<string> | null,
  now: number,
  signal?: AbortSignal
): Promise<AppStorageSweepResult> {
  if (activeSessionIds === null || signal?.aborted) {
    return { removed: 0, freedBytes: 0 }
  }
  const scratchRoot = nativeChatScratchRootFor(userDataPath)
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
    if (await containsShallowGitDirectory(folderPath)) {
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
  dirPath: string,
  matches: (name: string) => boolean,
  cutoffMs: number,
  signal?: AbortSignal
): Promise<AppStorageSweepResult> {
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

async function trimOversizedCookieDiagLog(userDataPath: string): Promise<AppStorageSweepResult> {
  const diagPath = join(userDataPath, 'cookie-import-diag.log')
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
  userDataPath: string,
  signal?: AbortSignal
): Promise<AppStorageSweepResult> {
  if (signal?.aborted) {
    return { removed: 0, freedBytes: 0 }
  }
  const storeDir = join(userDataPath, 'agent-dependency-cache', 'pnpm')
  const stat = await safeLstat(storeDir)
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    return { removed: 0, freedBytes: 0 }
  }
  const before = await measureTreeBytes(storeDir, signal)
  if (signal?.aborted || before === 0) {
    return { removed: 0, freedBytes: 0 }
  }
  const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  try {
    await execFileAsync(pnpmBin, ['store', 'prune'], {
      timeout: PNPM_PRUNE_TIMEOUT_MS,
      windowsHide: true,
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
  const now = options.now ?? Date.now()
  const { userDataPath, activeSessionIds, signal } = options
  const parts = [
    await sweepOrphanedScratch(userDataPath, activeSessionIds, now, signal),
    await sweepAgedFiles(
      join(userDataPath, 'Crashpad', 'completed'),
      (name) => name.toLowerCase().endsWith('.dmp'),
      now - CRASH_DUMP_RETENTION_MS,
      signal
    ),
    await sweepAgedFiles(
      join(userDataPath, 'Crashpad', 'pending'),
      (name) => name.toLowerCase().endsWith('.dmp'),
      now - CRASH_DUMP_RETENTION_MS,
      signal
    ),
    await sweepAgedFiles(
      join(userDataPath, 'logs'),
      (name) => ROTATED_LOG_NAME_RE.test(name),
      now - ROTATED_LOG_RETENTION_MS,
      signal
    ),
    await trimOversizedCookieDiagLog(userDataPath)
  ]
  if (options.prunePnpmStore) {
    parts.push(await pruneAgentPnpmStore(userDataPath, signal))
  }
  return parts.reduce(
    (acc, part) => ({
      removed: acc.removed + part.removed,
      freedBytes: acc.freedBytes + part.freedBytes
    }),
    { removed: 0, freedBytes: 0 }
  )
}
