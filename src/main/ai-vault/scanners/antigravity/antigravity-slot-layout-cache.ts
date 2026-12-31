import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import {
  DIRECTORY_MTIME_GRANULARITY_MS,
  type SessionDiscoveryStatCache
} from '../../discovery/session-discovery-stat-cache'
import { firstVisibleAntigravityArtifactFileName } from './antigravity-session-artifacts'
import {
  ANTIGRAVITY_FULL_TRANSCRIPT_FILE,
  ANTIGRAVITY_TRANSCRIPT_FILE
} from './session-scanner-antigravity-paths'

const MAX_CACHED_SLOTS = 2_048
// Bounds layout-cache trust when callers pass no statCache (matches chunk discovery cadence).
const SLOT_LAYOUT_NO_STAT_CACHE_TTL_MS = 5 * 60_000

type DirIdentity = {
  dev: number
  ino: number
  mtimeMs: number
}

type CachedSlotConversation = {
  convDev: number
  convIno: number
  convMtimeMs: number
  observedAt: number
  artifactFileName: string | null
  hasSystemDir: boolean
}

type CachedSlotLogs = {
  systemDev: number
  systemIno: number
  logsDev: number
  logsIno: number
  logsMtimeMs: number
  observedAt: number
  fileNames: readonly string[]
  hasChunksOnly: boolean
}

type CachedSlotBrain = {
  brainDev: number
  brainIno: number
  brainMtimeMs: number
  observedAt: number
  conversationIds: readonly string[]
  conversationsById: Map<string, CachedSlotConversation>
  logsByConversationId: Map<string, CachedSlotLogs>
}

export type SlotDirFs = {
  lstatDirIdentity: (dirPath: string) => Promise<DirIdentity | null>
  readDirSafe: (dirPath: string) => Promise<Dirent[] | null>
}

const slotBrainCache = new Map<string, CachedSlotBrain>()

function canReuseDirCache(
  observedAt: number,
  mtimeMs: number,
  statCache?: SessionDiscoveryStatCache
): boolean {
  if (statCache !== undefined && !statCache.isReusing) {
    return false
  }
  if (observedAt - mtimeMs < DIRECTORY_MTIME_GRANULARITY_MS) {
    return false
  }
  return statCache !== undefined || Date.now() - observedAt < SLOT_LAYOUT_NO_STAT_CACHE_TTL_MS
}

function hasUsableDirIdentity(dev: number, ino: number): boolean {
  return dev !== 0 || ino !== 0
}

function matchesDirIdentity(
  dev: number,
  ino: number,
  mtimeMs: number,
  current: DirIdentity
): boolean {
  return (
    hasUsableDirIdentity(current.dev, current.ino) &&
    dev === current.dev &&
    ino === current.ino &&
    mtimeMs === current.mtimeMs
  )
}

function touchCachedSlotBrain(slotDir: string): CachedSlotBrain | undefined {
  const entry = slotBrainCache.get(slotDir)
  if (!entry) {
    return undefined
  }
  slotBrainCache.delete(slotDir)
  slotBrainCache.set(slotDir, entry)
  return entry
}

function storeCachedSlotBrain(slotDir: string, entry: CachedSlotBrain): void {
  slotBrainCache.delete(slotDir)
  slotBrainCache.set(slotDir, entry)
  while (slotBrainCache.size > MAX_CACHED_SLOTS) {
    const oldest = slotBrainCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    slotBrainCache.delete(oldest)
  }
}

export async function resolveCachedSlotBrain(
  slotDir: string,
  brainDir: string,
  fs: SlotDirFs,
  statCache?: SessionDiscoveryStatCache
): Promise<CachedSlotBrain | null> {
  const brainStat = await fs.lstatDirIdentity(brainDir)
  if (brainStat === null) {
    slotBrainCache.delete(slotDir)
    return null
  }
  const cached = touchCachedSlotBrain(slotDir)
  if (
    cached &&
    matchesDirIdentity(cached.brainDev, cached.brainIno, cached.brainMtimeMs, brainStat) &&
    canReuseDirCache(cached.observedAt, cached.brainMtimeMs, statCache)
  ) {
    return cached
  }
  const entries = await fs.readDirSafe(brainDir)
  if (!entries) {
    slotBrainCache.delete(slotDir)
    return null
  }
  const conversationIds = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  const conversationsById = new Map<string, CachedSlotConversation>()
  const logsByConversationId = new Map<string, CachedSlotLogs>()
  if (cached) {
    for (const convId of conversationIds) {
      const existingConv = cached.conversationsById.get(convId)
      if (existingConv) {
        conversationsById.set(convId, existingConv)
      }
      const existingLogs = cached.logsByConversationId.get(convId)
      if (existingLogs) {
        logsByConversationId.set(convId, existingLogs)
      }
    }
  }
  const next: CachedSlotBrain = {
    brainDev: brainStat.dev,
    brainIno: brainStat.ino,
    brainMtimeMs: brainStat.mtimeMs,
    observedAt: Date.now(),
    conversationIds,
    conversationsById,
    logsByConversationId
  }
  storeCachedSlotBrain(slotDir, next)
  return next
}

export async function resolveCachedSlotConversation(
  brain: CachedSlotBrain,
  brainDir: string,
  convId: string,
  fs: SlotDirFs,
  statCache?: SessionDiscoveryStatCache
): Promise<{ convDir: string; conversation: CachedSlotConversation } | null> {
  const convDir = join(brainDir, convId)
  const convStat = await fs.lstatDirIdentity(convDir)
  if (convStat === null) {
    brain.conversationsById.delete(convId)
    brain.logsByConversationId.delete(convId)
    return null
  }
  const cached = brain.conversationsById.get(convId)
  if (
    cached &&
    matchesDirIdentity(cached.convDev, cached.convIno, cached.convMtimeMs, convStat) &&
    canReuseDirCache(cached.observedAt, cached.convMtimeMs, statCache)
  ) {
    return { convDir, conversation: cached }
  }
  const entries = await fs.readDirSafe(convDir)
  if (!entries) {
    brain.conversationsById.delete(convId)
    brain.logsByConversationId.delete(convId)
    return null
  }
  const artifactFileName = firstVisibleAntigravityArtifactFileName(entries)
  const hasSystemDir = entries.some(
    (entry) => entry.isDirectory() && entry.name === '.system_generated'
  )
  const next: CachedSlotConversation = {
    convDev: convStat.dev,
    convIno: convStat.ino,
    convMtimeMs: convStat.mtimeMs,
    observedAt: Date.now(),
    artifactFileName,
    hasSystemDir
  }
  brain.conversationsById.set(convId, next)
  if (!hasSystemDir) {
    brain.logsByConversationId.delete(convId)
  }
  return { convDir, conversation: next }
}

export async function resolveCachedConversationLogs(
  brain: CachedSlotBrain,
  brainDir: string,
  convId: string,
  fs: SlotDirFs,
  statCache?: SessionDiscoveryStatCache
): Promise<{ logsDir: string; logs: CachedSlotLogs } | null> {
  // Verify `.system_generated` is a real directory so symlinked subtrees cannot escape the slot.
  const systemDir = join(brainDir, convId, '.system_generated')
  const systemStat = await fs.lstatDirIdentity(systemDir)
  if (systemStat === null) {
    brain.logsByConversationId.delete(convId)
    return null
  }
  const logsDir = join(systemDir, 'logs')
  const logsStat = await fs.lstatDirIdentity(logsDir)
  if (logsStat === null) {
    brain.logsByConversationId.delete(convId)
    return null
  }
  statCache?.observeDirectory(
    logsDir,
    hasUsableDirIdentity(systemStat.dev, systemStat.ino) &&
      hasUsableDirIdentity(logsStat.dev, logsStat.ino)
      ? logsStat
      : null
  )
  const cached = brain.logsByConversationId.get(convId)
  if (
    cached &&
    hasUsableDirIdentity(systemStat.dev, systemStat.ino) &&
    cached.systemDev === systemStat.dev &&
    cached.systemIno === systemStat.ino &&
    matchesDirIdentity(cached.logsDev, cached.logsIno, cached.logsMtimeMs, logsStat) &&
    canReuseDirCache(cached.observedAt, cached.logsMtimeMs, statCache)
  ) {
    return { logsDir, logs: cached }
  }
  const entries = await fs.readDirSafe(logsDir)
  if (!entries) {
    brain.logsByConversationId.delete(convId)
    return null
  }
  const fileNames: string[] = []
  let hasChunksDir = false
  for (const entry of entries) {
    if (
      entry.isFile() &&
      (entry.name === ANTIGRAVITY_TRANSCRIPT_FILE ||
        entry.name === ANTIGRAVITY_FULL_TRANSCRIPT_FILE)
    ) {
      fileNames.push(entry.name)
    } else if (entry.isDirectory() && entry.name === 'chunks') {
      hasChunksDir = true
    }
  }
  const next: CachedSlotLogs = {
    systemDev: systemStat.dev,
    systemIno: systemStat.ino,
    logsDev: logsStat.dev,
    logsIno: logsStat.ino,
    logsMtimeMs: logsStat.mtimeMs,
    observedAt: Date.now(),
    fileNames,
    hasChunksOnly: fileNames.length === 0 && hasChunksDir
  }
  brain.logsByConversationId.set(convId, next)
  return { logsDir, logs: next }
}
