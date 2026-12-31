import {
  clearAiVaultBackgroundRestartCircuit,
  resetAiVaultScannerBackgroundForTests,
  scanAiVaultSessionsInBackground
} from '../scan-service/session-scanner-background'
import {
  carryOverUnconfirmedWslSessions,
  resetAiVaultWslSessionCarryover,
  startAiVaultWslSessionScan
} from './ai-vault-wsl-session-carryover'
import {
  isAiVaultScanCancelledError,
  type AiVaultConversationMarkdownArgs,
  type AiVaultListArgs,
  type AiVaultListResult
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultLocalScanKey,
  aiVaultLocalScanScopeKey
} from '#shared/ai-vault/scanning/ai-vault-local-scan-key'
import { AiVaultScanCoordinator } from '../scan-lifecycle/ai-vault-scan-coordinator'
import {
  resetAiVaultSessionSourcesForTests,
  resolveLocalAiVaultScanRoots
} from '../discovery/ai-vault-scan-roots'
import {
  archivedWorkerThreadsRevision,
  readArchivedWorkerThreadIds
} from '../../codex/history/archive/codex-archived-worker-threads'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveCodexConversationPage } from './codex-paginated-session-rows'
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
} from '#shared/ai-vault/scanning/ai-vault-session-depth'
import { errorMessage } from '#shared/errors/error-message'

// Desktop and runtime RPC share this cache to avoid duplicate scans when mobile and desktop open together.
const AI_VAULT_CACHE_TTL_MS = 60_000
// Why several: readers with other scopes (a plugin, the mobile app) must not evict the panel's list.
const AI_VAULT_CACHE_MAX_ENTRIES = 4

export class AiVaultLocalScanError extends Error {
  constructor(
    readonly scanId: string,
    readonly original: unknown
  ) {
    super(errorMessage(original))
  }
}

type CachedAiVaultList = {
  key: string
  depth: AiVaultSessionDepth
  result: AiVaultListResult
  expiresAt: number
  archivedThreadsRevision: number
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
  const wslScan = startAiVaultWslSessionScan()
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
      const scope = await resolveAiVaultScopeRealPaths(args?.scopePaths ?? [])
      const { roots, wslConfirmed } = await resolveLocalAiVaultScanRoots({
        includeAntigravitySummaryReaders: true,
        includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions === true
      })
      const archivedThreadsRevision = archivedWorkerThreadsRevision()
      const archivedCodexThreadIds = await readArchivedWorkerThreadIds().then(
        (ids) => [...ids],
        (error: unknown) => {
          console.warn('[ai-vault] could not read the Codex workers Orca archived', error)
          return undefined
        }
      )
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
          includeArchived: args?.includeArchived,
          limit: args?.limit,
          unlimited: args?.unlimited,
          scopePaths: args?.scopePaths ? scope.scanScopePaths : undefined,
          scopeOnly: args?.scopeOnly,
          ...roots,
          // Listing only: search has no conversation to index in these sessions.
          cursorAcpSessions: getStructuredAgentSessionHost()
            ? (
                await import('../structured-sessions/cursor-chat-acp-sessions')
              ).cursorChatAcpSessions()
            : undefined,
          archivedCodexThreadIds
        },
        scanSignal,
        scanProgressWithAliases
      )
      const result = carryOverUnconfirmedWslSessions(
        key,
        { ...attachAiVaultScopeCwdAliases(scanned, scope), scanId },
        wslConfirmed,
        wslScan,
        roots.wslHomeDirs ?? []
      )
      // Return pre-invalidation results to their caller, but never repopulate the cache with them.
      const preparingWslReader =
        result.wslReaderPreparing === true ||
        result.issues.some((issue) => issue.messageCode === 'openCodeWslReaderPreparing')
      if (
        !scanSignal.aborted &&
        startGeneration === cacheGeneration &&
        startForcedRefresh === forcedRefreshEpoch
      ) {
        const current = cachedLists.get(key)
        if (
          args?.force === true ||
          !current ||
          current.expiresAt <= Date.now() ||
          current.archivedThreadsRevision !== archivedWorkerThreadsRevision() ||
          !aiVaultCachedDepthServes(current.depth, depth, args?.scopePaths)
        ) {
          // A forced refresh supersedes every list: an older one for another scope (the
          // scope-only view a full list also serves) must not be served after it.
          if (args?.force === true) {
            forgetAllCachedLists()
            forcedRefreshEpoch++
          }
          // An archive during the scan can move a worker out of sight of both folders it read.
          const sawArchivedThreads =
            archivedCodexThreadIds !== undefined &&
            archivedThreadsRevision === archivedWorkerThreadsRevision()
          if (!preparingWslReader && sawArchivedThreads) {
            rememberCachedList({
              key,
              depth,
              result,
              expiresAt: Date.now() + AI_VAULT_CACHE_TTL_MS,
              archivedThreadsRevision
            })
          }
        }
      }
      return result
    }
  })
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
      entry.archivedThreadsRevision === archivedWorkerThreadsRevision() &&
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

function forgetAllCachedLists(): void {
  for (const key of cachedLists.keys()) {
    forgetCachedList(key)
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

/** Resolve a row on its owning host before reading any client-supplied transcript path. */
export async function findLocalHistorySession(
  source: AiVaultConversationMarkdownArgs,
  fresh = false
) {
  const match = (result: AiVaultListResult) => {
    const matches = (row: AiVaultListResult['sessions'][number]) =>
      row.agent === source.agent &&
      row.filePath === source.filePath &&
      row.sessionId === source.sessionId
    const row = result.sessions.find(matches)
    return row?.agent === 'codex' ? resolveCodexConversationPage(result.sessions, row) : row
  }
  for (const entry of cachedLists.values()) {
    if (fresh || source.agent === 'codex') {
      break
    } // A limited scan may omit a reverted or archived page.
    const row = match(entry.result)
    if (row) {
      return row
    }
  }
  return match(
    await listAiVaultSessions({
      unlimited: true,
      force: fresh || source.agent === 'codex',
      includeAntigravityIdeSessions: source.agent === 'antigravity'
    })
  )
}

// Invalidate cached results and disarm in-flight cache writes after deletion.
export function invalidateAiVaultSessionListCache(): void {
  cacheGeneration++
  forgetAllCachedLists()
  // A deleted WSL session must not come back as a carried-over row.
  resetAiVaultWslSessionCarryover()
}

export function resetAiVaultSessionListCacheForTests(): void {
  invalidateAiVaultSessionListCache()
  scanCoordinator = new AiVaultScanCoordinator()
  resetAiVaultSessionSourcesForTests()
  resetAiVaultScannerBackgroundForTests()
}
