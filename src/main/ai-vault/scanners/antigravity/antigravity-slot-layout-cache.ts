import type { Dirent } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  DIRECTORY_MTIME_GRANULARITY_MS,
  type SessionDiscoveryStatCache
} from '../../discovery/session-discovery-stat-cache'
import { firstVisibleAntigravityArtifactFileName } from './antigravity-session-artifacts'
import {
  ANTIGRAVITY_FULL_TRANSCRIPT_FILE,
  ANTIGRAVITY_TRANSCRIPT_FILE
} from './session-scanner-antigravity-paths'

// Sized above multi-thousand-chat profiles so sequential scans never thrash LRU.
const MAX_CACHED_SLOTS = 16_384
const MAX_CACHED_BRAIN_ROOTS = 64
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

export type CachedSlotBrain = {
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
  statDirIdentity?: (dirPath: string) => Promise<DirIdentity | null>
  readDirSafe: (dirPath: string) => Promise<Dirent[] | null>
}

const slotBrainCache = new Map<string, CachedSlotBrain>()
const brainRootCache = new Map<string, CachedSlotBrain>()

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

function matchesDirIdentity(
  dev: number,
  ino: number,
  mtimeMs: number,
  current: DirIdentity
): boolean {
  return (
    current.dev !== 0 && dev === current.dev && ino === current.ino && mtimeMs === current.mtimeMs
  )
}

function touchCachedBrain(
  cache: Map<string, CachedSlotBrain>,
  key: string
): CachedSlotBrain | undefined {
  const entry = cache.get(key)
  if (!entry) {
    return undefined
  }
  cache.delete(key)
  cache.set(key, entry)
  return entry
}

function storeCachedBrain(
  cache: Map<string, CachedSlotBrain>,
  key: string,
  entry: CachedSlotBrain,
  maxSize: number
): void {
  cache.delete(key)
  cache.set(key, entry)
  while (cache.size > maxSize) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) {
      break
    }
    cache.delete(oldest)
  }
}

export function pruneCachedSlotsForRoot(
  slotsRoot: string,
  liveSlotNames: ReadonlySet<string>
): void {
  const normalizedRoot = dirname(join(slotsRoot, '-'))
  for (const slotDir of slotBrainCache.keys()) {
    if (dirname(slotDir) === normalizedRoot && !liveSlotNames.has(basename(slotDir))) {
      slotBrainCache.delete(slotDir)
    }
  }
}

export async function resolveCachedSlotBrain(
  slotDir: string,
  brainDir: string,
  fs: SlotDirFs,
  statCache?: SessionDiscoveryStatCache,
  standalone = false
): Promise<CachedSlotBrain | null> {
  const cache = standalone ? brainRootCache : slotBrainCache
  const brainStat = await (standalone && fs.statDirIdentity
    ? fs.statDirIdentity(brainDir)
    : fs.lstatDirIdentity(brainDir))
  if (brainStat === null) {
    cache.delete(slotDir)
    return null
  }
  const cached = touchCachedBrain(cache, slotDir)
  if (
    cached &&
    matchesDirIdentity(cached.brainDev, cached.brainIno, cached.brainMtimeMs, brainStat) &&
    canReuseDirCache(cached.observedAt, cached.brainMtimeMs, statCache)
  ) {
    return cached
  }
  const entries = await fs.readDirSafe(brainDir)
  if (!entries) {
    cache.delete(slotDir)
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
  if (brainStat.dev !== 0) {
    storeCachedBrain(cache, slotDir, next, standalone ? MAX_CACHED_BRAIN_ROOTS : MAX_CACHED_SLOTS)
  } else {
    cache.delete(slotDir)
  }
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

function parseConversationLogsEntries(entries: readonly Dirent[]): {
  fileNames: string[]
  hasChunksOnly: boolean
} {
  const fileNames: string[] = []
  let hasChunksDir = false
  // Order full transcript first so reuse passes can skip statting its outranked compact sibling.
  for (const entry of entries) {
    if (entry.isFile()) {
      if (entry.name === ANTIGRAVITY_FULL_TRANSCRIPT_FILE) {
        fileNames.unshift(entry.name)
      } else if (entry.name === ANTIGRAVITY_TRANSCRIPT_FILE) {
        fileNames.push(entry.name)
      }
    } else if (entry.isDirectory() && entry.name === 'chunks') {
      hasChunksDir = true
    }
  }
  return { fileNames, hasChunksOnly: fileNames.length === 0 && hasChunksDir }
}

/** Dirent-only walk for dev=0 filesystems (e.g. WSL 9P) where directory identity cannot cache. */
export async function resolveDirentConversationLogs(
  brainDir: string,
  convId: string,
  fs: Pick<SlotDirFs, 'readDirSafe'>
): Promise<{
  convDir: string
  artifactFileName: string | null
  logs: { logsDir: string; fileNames: readonly string[]; hasChunksOnly: boolean } | null
} | null> {
  const convDir = join(brainDir, convId)
  const convEntries = await fs.readDirSafe(convDir)
  if (!convEntries) {
    return null
  }
  const artifactFileName = firstVisibleAntigravityArtifactFileName(convEntries)
  if (!convEntries.some((entry) => entry.isDirectory() && entry.name === '.system_generated')) {
    return { convDir, artifactFileName, logs: null }
  }
  const systemDir = join(convDir, '.system_generated')
  const systemEntries = await fs.readDirSafe(systemDir)
  if (!systemEntries?.some((entry) => entry.isDirectory() && entry.name === 'logs')) {
    return { convDir, artifactFileName, logs: null }
  }
  const logsDir = join(systemDir, 'logs')
  const logsEntries = await fs.readDirSafe(logsDir)
  if (!logsEntries) {
    return { convDir, artifactFileName, logs: null }
  }
  return {
    convDir,
    artifactFileName,
    logs: { logsDir, ...parseConversationLogsEntries(logsEntries) }
  }
}

export async function resolveCachedConversationLogs(
  brain: CachedSlotBrain,
  brainDir: string,
  convId: string,
  fs: SlotDirFs,
  statCache?: SessionDiscoveryStatCache
): Promise<{
  logsDir: string
  logs: CachedSlotLogs
  logsMtimeMs: number
  reusedCache: boolean
} | null> {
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
  const cached = brain.logsByConversationId.get(convId)
  if (
    cached &&
    systemStat.dev !== 0 &&
    cached.systemDev === systemStat.dev &&
    cached.systemIno === systemStat.ino &&
    matchesDirIdentity(cached.logsDev, cached.logsIno, cached.logsMtimeMs, logsStat) &&
    canReuseDirCache(cached.observedAt, cached.logsMtimeMs, statCache)
  ) {
    return { logsDir, logs: cached, logsMtimeMs: logsStat.mtimeMs, reusedCache: true }
  }
  const entries = await fs.readDirSafe(logsDir)
  if (!entries) {
    brain.logsByConversationId.delete(convId)
    return null
  }
  const { fileNames, hasChunksOnly } = parseConversationLogsEntries(entries)
  const next: CachedSlotLogs = {
    systemDev: systemStat.dev,
    systemIno: systemStat.ino,
    logsDev: logsStat.dev,
    logsIno: logsStat.ino,
    logsMtimeMs: logsStat.mtimeMs,
    observedAt: Date.now(),
    fileNames,
    hasChunksOnly
  }
  brain.logsByConversationId.set(convId, next)
  return { logsDir, logs: next, logsMtimeMs: logsStat.mtimeMs, reusedCache: false }
}
