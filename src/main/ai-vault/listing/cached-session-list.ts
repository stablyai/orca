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
  type AiVaultListArgs,
  type AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultLocalScanKey,
  aiVaultLocalScanScopeKey
} from '../../../shared/ai-vault/scanning/ai-vault-local-scan-key'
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
import {
  listWorkspaceOwnedSessionKeys,
  listWorkspacePlacedSessions,
  workspaceScopeOwnerFromListArgs
} from '../structured-sessions/workspace-scope-ownership'
import { errorMessage } from '../../../shared/errors/error-message'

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
  /** Snapshot of owned `"agent\0sessionId"` keys when `scopeWorkspaceSharesPath` filtered this list. */
  ownedSessionKeysKey: string | null
  placedSessionKeysKey: string | null
}

function ownedSessionKeysFingerprint(keys: readonly string[] | null | undefined): string | null {
  return keys ? [...keys].sort().join('\x01') : null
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
  const workspaceOwner = workspaceScopeOwnerFromListArgs(args)
  const checkOwnership = workspaceOwner?.sharesPath === true
  const initialOwnedSessionKeys = checkOwnership
    ? (listWorkspaceOwnedSessionKeys(workspaceOwner) ?? undefined)
    : undefined
  const initialOwnedSessionKeysKey = checkOwnership
    ? ownedSessionKeysFingerprint(initialOwnedSessionKeys)
    : null
  const initialPlaced = workspaceOwner ? listWorkspacePlacedSessions(workspaceOwner) : null
  const initialPlacedKeys = initialPlaced?.sessionKeys.length ? initialPlaced.sessionKeys : null
  const initialPlacedKeysKey = ownedSessionKeysFingerprint(initialPlacedKeys)
  // A full list for the same paths lacks owner pre-filtering and placed group-room sessions from other workspaces.
  const fullKey =
    args?.scopeOnly && !args.scopeWorkspaceSharesPath && !initialPlacedKeysKey
      ? aiVaultLocalScanScopeKey({ ...args, scopeOnly: false })
      : key
  const cachedList =
    args?.force === true
      ? undefined
      : servingCachedList([key, fullKey], depth, args, now, {
          checkOwnership,
          ownedKey: initialOwnedSessionKeysKey,
          placedKey: initialPlacedKeysKey
        })
  if (cachedList) {
    return initialPlacedKeys !== null && cachedList.key === key && cachedList.depth === depth
      ? cachedList.result
      : truncateAiVaultListResult(cachedList.result, depth, args?.scopePaths)
  }
  // Capture before the coordinator's start microtask so intervening invalidation still rejects the result.
  const startGeneration = cacheGeneration
  const startForcedRefresh = forcedRefreshEpoch
  const wslScan = startAiVaultWslSessionScan()
  let progress: LocalAiVaultScanProgressHandle | null = null
  return scanCoordinator.run({
    // Isolate invalidated and differently owned scans without changing the key used by progress readers.
    key: JSON.stringify({
      scanKey,
      generation: startGeneration,
      ownedSessionKeysKey: initialOwnedSessionKeysKey,
      placedSessionKeysKey: initialPlacedKeysKey
    }),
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
      const scopeOwnedSessionKeys = initialOwnedSessionKeys
      const startOwnedSessionKeysKey = initialOwnedSessionKeysKey
      const scopePlacedPaths =
        workspaceOwner && initialPlacedKeys
          ? listWorkspacePlacedSessions(workspaceOwner, roots.folderWorkspacePathsById)?.scopePaths
          : undefined
      const scanned = await scanAiVaultSessionsInBackground(
        {
          includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions,
          includeArchived: args?.includeArchived,
          limit: args?.limit,
          unlimited: args?.unlimited,
          scopePaths: args?.scopePaths ? scope.scanScopePaths : undefined,
          scopeOnly: args?.scopeOnly,
          ...(workspaceOwner
            ? {
                scopeWorkspaceId: workspaceOwner.worktreeId,
                ...(workspaceOwner.priorWorktreeIds
                  ? { scopeWorkspacePriorIds: workspaceOwner.priorWorktreeIds }
                  : {}),
                ...(workspaceOwner.sharesPath ? { scopeWorkspaceSharesPath: true } : {}),
                ...(scopeOwnedSessionKeys !== undefined ? { scopeOwnedSessionKeys } : {}),
                ...(initialPlacedKeys ? { scopePlacedSessionKeys: initialPlacedKeys } : {}),
                ...(scopePlacedPaths?.length ? { scopePlacedPaths } : {})
              }
            : {}),
          ...roots,
          // Listing only: search has no conversation to index in these sessions.
          cursorAcpSessions: cursorChatAcpSessions()
        },
        scanSignal,
        scanProgressWithAliases
      )
      const result = carryOverUnconfirmedWslSessions(
        key,
        { ...attachAiVaultScopeCwdAliases(scanned, scope), scanId },
        wslConfirmed,
        wslScan
      )
      // Return pre-invalidation results to their caller, but never repopulate the cache with them.
      const preparingWslReader =
        result.wslReaderPreparing === true ||
        result.issues.some((issue) => issue.messageCode === 'openCodeWslReaderPreparing')
      const currentOwnedSessionKeysKey = checkOwnership
        ? ownedSessionKeysFingerprint(listWorkspaceOwnedSessionKeys(workspaceOwner))
        : null
      const currentPlacedKeys = workspaceOwner
        ? listWorkspacePlacedSessions(workspaceOwner)?.sessionKeys
        : undefined
      const currentPlacedKeysKey = currentPlacedKeys?.length
        ? ownedSessionKeysFingerprint(currentPlacedKeys)
        : null
      if (
        !scanSignal.aborted &&
        startGeneration === cacheGeneration &&
        startForcedRefresh === forcedRefreshEpoch
      ) {
        const ownershipUnchanged =
          currentOwnedSessionKeysKey === startOwnedSessionKeysKey &&
          currentPlacedKeysKey === initialPlacedKeysKey
        const current = cachedLists.get(key)
        const shouldRefreshCache =
          args?.force === true ||
          !current ||
          current.expiresAt <= Date.now() ||
          !aiVaultCachedDepthServes(current.depth, depth, args?.scopePaths) ||
          (checkOwnership && current.ownedSessionKeysKey !== startOwnedSessionKeysKey) ||
          current.placedSessionKeysKey !== initialPlacedKeysKey
        if (shouldRefreshCache) {
          // A forced refresh supersedes every list even if ownership changed mid-scan.
          if (args?.force === true) {
            forgetAllCachedLists()
            forcedRefreshEpoch++
          }
          if (!preparingWslReader && ownershipUnchanged) {
            rememberCachedList({
              key,
              depth,
              result,
              expiresAt: Date.now() + AI_VAULT_CACHE_TTL_MS,
              ownedSessionKeysKey: startOwnedSessionKeysKey,
              placedSessionKeysKey: initialPlacedKeysKey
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
  now: number,
  own: { checkOwnership: boolean; ownedKey: string | null; placedKey: string | null }
): CachedAiVaultList | undefined {
  for (const key of keys) {
    const entry = cachedLists.get(key)
    if (
      entry &&
      entry.expiresAt > now &&
      aiVaultCachedDepthServes(entry.depth, depth, args?.scopePaths) &&
      (!own.checkOwnership || entry.ownedSessionKeysKey === own.ownedKey) &&
      entry.placedSessionKeysKey === own.placedKey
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
