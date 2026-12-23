import {
  clearAiVaultBackgroundRestartCircuit,
  resetAiVaultScannerBackgroundForTests,
  scanAiVaultSessionsInBackground
} from '../scan-service/session-scanner-background'
import {
  beginAiVaultWslSessionScan,
  resetAiVaultWslSessionCarryover
} from './ai-vault-wsl-session-carryover'
import {
  isAiVaultScanCancelledError,
  type AiVaultListArgs,
  type AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultLocalScanKey,
  aiVaultLocalScanScopeKey
} from '../../../shared/ai-vault/scanning/ai-vault-local-scan-key'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { AiVaultScanCoordinator } from '../scan-lifecycle/ai-vault-scan-coordinator'
import {
  resetAiVaultSessionSourcesForTests,
  resolveLocalAiVaultScanRoots
} from '../discovery/ai-vault-scan-roots'
import { cursorChatAcpSessions } from '../structured-sessions/cursor-chat-acp-sessions'
import {
  attachAiVaultScopeCwdAliases,
  resolveAiVaultScopeRealPaths
} from '../scope/session-scope-real-paths'
import {
  startLocalAiVaultScanProgress,
  type LocalAiVaultScanProgressHandle
} from '../scan-lifecycle/ai-vault-local-scan-progress'
import {
  aiVaultCachedDepthServes,
  requestedAiVaultSessionDepth,
  truncateAiVaultListResult,
  type AiVaultSessionDepth
} from '../../../shared/ai-vault/scanning/ai-vault-session-depth'

// Desktop and runtime RPC share this cache to avoid duplicate scans when mobile and desktop open together.
const AI_VAULT_CACHE_TTL_MS = 60_000
// Why several: readers with other scopes (a plugin, the mobile app) must not evict the panel's list.
const AI_VAULT_CACHE_MAX_ENTRIES = 4

export class AiVaultLocalScanError extends Error {
  constructor(
    readonly scanId: string,
    readonly original: unknown
  ) {
    super(original instanceof Error ? original.message : String(original))
  }
}

type CachedAiVaultList = {
  key: string
  depth: AiVaultSessionDepth
  confirmed: boolean
  result: AiVaultListResult
  expiresAt: number
}

// Least recently used first.
const cachedLists = new Map<string, CachedAiVaultList>()
// One per cached list, cleared whenever the list leaves the cache.
const expiryTimers = new Map<string, NodeJS.Timeout>()
let scanCoordinator = new AiVaultScanCoordinator()
// Reject cache writes from scans that began before invalidation, or late results can resurrect deleted sessions.
let cacheGeneration = 0
// Advances on each forced refresh, so a scan that began before one cannot cache its older result.
let forcedRefreshEpoch = 0

export async function listAiVaultSessions(
  args?: AiVaultListArgs,
  options: { signal?: AbortSignal } = {}
): Promise<AiVaultListResult> {
  const key = aiVaultLocalScanScopeKey(args)
  const depth = requestedAiVaultSessionDepth(args)
  const scanKey = aiVaultLocalScanKey(args)
  const now = Date.now()
  if (args?.force === true) {
    clearAiVaultBackgroundRestartCircuit()
  }
  // A full list for the same paths holds every row a scope-only one would, so All -> Project needs no rescan.
  const fullKey = args?.scopeOnly ? aiVaultLocalScanScopeKey({ ...args, scopeOnly: false }) : key
  const cachedList =
    args?.force === true ? undefined : servingCachedList([key, fullKey], depth, args, now)
  if (cachedList) {
    return truncateAiVaultListResult(cachedList.result, depth, args?.scopePaths)
  }
  // Capture before the coordinator's start microtask so intervening invalidation still rejects the result.
  const startGeneration = cacheGeneration
  const startForcedRefresh = forcedRefreshEpoch
  const cachedScanAtStart = cachedLists.get(key)?.result.scanId
  let progress: LocalAiVaultScanProgressHandle | null = null
  return scanCoordinator.run({
    // Isolate invalidated scans without changing the key used by progress readers.
    key: JSON.stringify({ scanKey, generation: startGeneration }),
    force: args?.force,
    signal: options.signal,
    onCreate: (scanId) => {
      progress = startLocalAiVaultScanProgress(scanKey, scanId)
    },
    onError: () => progress?.fail(),
    onReject: (error, scanId) =>
      isAiVaultScanCancelledError(error) ? error : new AiVaultLocalScanError(scanId, error),
    start: async (scanSignal, scanId) => {
      const scanProgress = progress
      if (!scanProgress) {
        throw new Error('Local scan progress was not created.')
      }
      const wslScan = beginAiVaultWslSessionScan(key, depth)
      try {
        const scope = await resolveAiVaultScopeRealPaths(args?.scopePaths ?? [])
        const { roots, wslConfirmed } = await resolveLocalAiVaultScanRoots({
          includeAntigravitySummaryReaders: true,
          includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions === true
        })
        const scanProgressWithAliases: LocalAiVaultScanProgressHandle = {
          ...scanProgress,
          partialSessions: (sessions) => {
            const aliased = attachAiVaultScopeCwdAliases(
              { sessions, issues: [], scannedAt: '' },
              scope
            ).sessions
            scanProgress.partialSessions?.(aliased)
          }
        }
        const scanned = await scanAiVaultSessionsInBackground(
          {
            includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions,
            limit: args?.limit,
            unlimited: args?.unlimited,
            scopePaths: args?.scopePaths ? scope.scanScopePaths : undefined,
            scopeOnly: args?.scopeOnly,
            ...roots,
            // Listing only: search has no conversation to index in these sessions.
            cursorAcpSessions: cursorChatAcpSessions()
          },
          scanSignal,
          scanProgressWithAliases
        )
        const live =
          !scanSignal.aborted && !scanned.cancelled && startGeneration === cacheGeneration
        const canRefresh = live && startForcedRefresh === forcedRefreshEpoch
        const preparingWslReader =
          scanned.wslReaderPreparing === true ||
          scanned.issues.some((issue) => issue.messageCode === 'openCodeWslReaderPreparing')
        const canCacheList = canRefresh && !preparingWslReader
        const local = { ...attachAiVaultScopeCwdAliases(scanned, scope), scanId }
        const confirmedHomes = wslConfirmed && !preparingWslReader ? roots.wslHomeDirs : null
        const result = live ? wslScan.apply(local, confirmedHomes, canCacheList) : local
        // A newer scan at another depth can supersede the rows but not the requested refresh.
        if (canRefresh && args?.force === true) {
          const keepConfirmed = wslScan.superseded && cachedLists.get(key)?.confirmed
          clearCachedLists(keepConfirmed ? key : undefined)
          forcedRefreshEpoch++
        }
        if (canCacheList && wslScan.canPublishList) {
          const current = cachedLists.get(key)
          const now = Date.now()
          const fresh = current && current.expiresAt > now
          // An inconclusive probe can serve its caller but cannot displace a healthy page.
          if (fresh && current.confirmed && !wslConfirmed) {
            return result
          }
          const candidate = {
            key,
            depth,
            result,
            confirmed: wslConfirmed,
            expiresAt: now + AI_VAULT_CACHE_TTL_MS
          }
          if (fresh && current.result.scanId !== cachedScanAtStart && wslConfirmed) {
            const newer = wslScan.superseded ? current : candidate
            const older = wslScan.superseded ? candidate : current
            // A third scan can update the tail independently of both prefixes.
            const preferred = wslScan.singleOverlap
              ? retainCompatibleDepth(newer, older, args?.scopePaths)
              : newer
            if (preferred !== current) {
              rememberCachedList(preferred)
            }
          } else if (
            !wslScan.superseded &&
            (!fresh || !aiVaultCachedDepthServes(current.depth, depth, args?.scopePaths))
          ) {
            rememberCachedList(candidate)
          }
        }
        return result
      } finally {
        wslScan.finish()
      }
    }
  })
}

// A deep local scan can keep serving both readers when the newer page confirms its prefix.
function retainCompatibleDepth(
  newer: CachedAiVaultList,
  older: CachedAiVaultList,
  scopePaths?: readonly string[]
): CachedAiVaultList {
  const prefix = newer.result.sessions
  const deep = older.result.sessions
  if (
    !newer.confirmed ||
    !older.confirmed ||
    newer.depth === older.depth ||
    !aiVaultCachedDepthServes(older.depth, newer.depth, scopePaths) ||
    (prefix.length !== newer.depth && prefix.length !== deep.length) ||
    prefix.some((row, i) => row.id !== deep[i]?.id) ||
    deep.some((row, i) => i >= prefix.length && isWslUncPath(row.filePath))
  ) {
    return newer
  }
  return {
    ...older,
    expiresAt: Math.min(newer.expiresAt, older.expiresAt),
    result: {
      ...newer.result,
      scannedAt: older.result.scannedAt,
      fingerprint: undefined,
      sessions: deep.map((row, i) => prefix[i] ?? row)
    }
  }
}

/** The fresh entry for the first key that serves this depth; a hit becomes the most recent. */
function servingCachedList(
  keys: readonly string[],
  depth: AiVaultSessionDepth,
  args: AiVaultListArgs | undefined,
  now: number
): CachedAiVaultList | undefined {
  for (const key of keys) {
    const entry = cachedLists.get(key)
    if (
      entry &&
      entry.expiresAt > now &&
      aiVaultCachedDepthServes(entry.depth, depth, args?.scopePaths)
    ) {
      cachedLists.delete(key)
      cachedLists.set(key, entry)
      return entry
    }
  }
  return undefined
}

function forgetCachedList(key: string): void {
  cachedLists.delete(key)
  clearTimeout(expiryTimers.get(key))
  expiryTimers.delete(key)
}

function clearCachedLists(exceptKey?: string): void {
  for (const key of cachedLists.keys()) {
    if (key !== exceptKey) {
      forgetCachedList(key)
    }
  }
}

function rememberCachedList(entry: CachedAiVaultList): void {
  forgetCachedList(entry.key)
  cachedLists.set(entry.key, entry)
  // An expired list is never served, and a whole history's list is tens of MB of main's heap.
  const timer = setTimeout(() => forgetCachedList(entry.key), entry.expiresAt - Date.now())
  timer.unref()
  expiryTimers.set(entry.key, timer)
  for (const oldest of cachedLists.keys()) {
    if (cachedLists.size <= AI_VAULT_CACHE_MAX_ENTRIES) {
      break
    }
    forgetCachedList(oldest)
  }
}

export function aiVaultSessionListCacheGeneration(): number {
  return cacheGeneration
}

// Invalidate cached results and disarm in-flight cache writes after deletion.
export function invalidateAiVaultSessionListCache(): void {
  cacheGeneration++
  clearCachedLists()
  // A deleted WSL session must not come back as a carried-over row.
  resetAiVaultWslSessionCarryover()
}

export function resetAiVaultSessionListCacheForTests(): void {
  invalidateAiVaultSessionListCache()
  scanCoordinator = new AiVaultScanCoordinator()
  resetAiVaultSessionSourcesForTests()
  resetAiVaultScannerBackgroundForTests()
}
