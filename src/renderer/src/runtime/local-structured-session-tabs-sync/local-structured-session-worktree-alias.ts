import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  RuntimeMobileSessionTabsRemovedResult,
  RuntimeMobileSessionTabsResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import { namesSameLocalDirectory } from '../../../../shared/worktree/local-directory-identity'
import { getRendererAppPlatform } from '../../app-shell/platform/renderer-app-platform'
import { resolveExplicitWorktreeOperationRouteResult } from '../../lib/workspace/ownership/worktree-operation-catalog-route'
import {
  getExecutionHostIdForWorktree,
  getKnownExecutionHostIdForWorktree
} from '../../lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '../../lib/workspace/ownership/worktree-runtime-owner-state'
import {
  catalogWorkspaceIds,
  type StructuredSessionTabPublicationVersion
} from '../native-chat/local-sessions/local-structured-session-tab-retirement'
import type { WebSessionTabsSyncState } from '../web-session-tabs-sync/state'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from './inventory-generation-fence'

type CatalogIdentityCache = {
  ids: Set<string>
  byIdentity: Map<string, string[]>
}

let catalogIdentityCache: CatalogIdentityCache | null = null

// Lazy identity index built only on an exact-ID miss and keyed by the cached catalog Set identity.
function getCatalogIdsByIdentity(ids: Set<string>): Map<string, string[]> {
  if (catalogIdentityCache?.ids === ids) {
    return catalogIdentityCache.byIdentity
  }
  const byIdentity = new Map<string, string[]>()
  for (const id of ids) {
    const key = worktreeIdentityKey(id)
    const existing = byIdentity.get(key)
    if (existing) {
      existing.push(id)
    } else {
      byIdentity.set(key, [id])
    }
  }
  catalogIdentityCache = { ids, byIdentity }
  return byIdentity
}

export function isHeadlessStructuredSessionEpoch(publicationEpoch: string): boolean {
  const base = publicationEpoch.split(':headless-merge:')[0] ?? publicationEpoch
  return (
    base.startsWith('structured:') ||
    base.startsWith('headless:') ||
    base.startsWith('headless-hydrated:')
  )
}

function isRetraction(snapshot: RuntimeMobileSessionTabsResult): boolean {
  return (snapshot as Partial<RuntimeMobileSessionTabsRemovedResult>).removed === true
}

/** Resolve a positively local catalog worktree alias (e.g. Windows slash/case or macOS NFC/NFD spelling) when uniquely matched. */
export function resolveLocalStructuredSessionCatalogWorktreeId(
  state: WorktreeRuntimeOwnerState,
  worktreeId: string,
  platform: NodeJS.Platform = getRendererAppPlatform()
): string {
  const exactIds = catalogWorkspaceIds(state)
  if (exactIds.has(worktreeId)) {
    return worktreeId
  }
  const candidates = getCatalogIdsByIdentity(exactIds).get(worktreeIdentityKey(worktreeId))
  if (!candidates || candidates.length === 0) {
    return worktreeId
  }
  let matched: string | null = null
  for (const candidate of candidates) {
    if (
      !namesSameLocalDirectory(candidate, worktreeId, platform) ||
      // Positive local ownership only: ambiguous remote twins return null from getKnownExecutionHostIdForWorktree.
      getKnownExecutionHostIdForWorktree(state, candidate) !== LOCAL_EXECUTION_HOST_ID
    ) {
      continue
    }
    if (matched !== null) {
      return worktreeId
    }
    matched = candidate
  }
  return matched ?? worktreeId
}

/**
 * Remap a startup/headless structured-chat snapshot onto its unique local catalog spelling when
 * the host persisted an equivalent path and the renderer has not yet published that workspace.
 * Retractions follow the recorded `sourceWorktree` only while that source still owns the canonical
 * tabs (so genuine last-chat closes clear canonical, while post-absorption retractions never do).
 */
export function resolveIncomingLocalStructuredSessionSnapshot(
  state: WorktreeRuntimeOwnerState,
  snapshot: RuntimeMobileSessionTabsResult,
  rawBatchWorktrees: ReadonlySet<string> | null,
  priorByWorktree: ReadonlyMap<string, StructuredSessionTabPublicationVersion>,
  options: { skipAliasRemap?: boolean; platform?: NodeJS.Platform } = {}
): RuntimeMobileSessionTabsResult {
  if (options.skipAliasRemap || priorByWorktree.has(snapshot.worktree)) {
    return snapshot
  }
  const platform = options.platform ?? getRendererAppPlatform()
  if (isRetraction(snapshot)) {
    const canonical = resolveLocalStructuredSessionCatalogWorktreeId(
      state,
      snapshot.worktree,
      platform
    )
    if (
      canonical !== snapshot.worktree &&
      !rawBatchWorktrees?.has(canonical) &&
      priorByWorktree.get(canonical)?.sourceWorktree === snapshot.worktree
    ) {
      return { ...snapshot, worktree: canonical }
    }
    return snapshot
  }
  if (!isHeadlessStructuredSessionEpoch(snapshot.publicationEpoch)) {
    return snapshot
  }
  const canonical = resolveLocalStructuredSessionCatalogWorktreeId(
    state,
    snapshot.worktree,
    platform
  )
  if (canonical === snapshot.worktree || rawBatchWorktrees?.has(canonical)) {
    return snapshot
  }
  const priorCanonical = priorByWorktree.get(canonical)
  // Once canonical is populated, only the same remapped sourceWorktree may update it (including across epoch rotations); a canonical renderer or separate canonical headless publisher is never overwritten.
  if (priorCanonical && priorCanonical.sourceWorktree !== snapshot.worktree) {
    return snapshot
  }
  return { ...snapshot, worktree: canonical }
}

function isEligibleLocalWorktree(state: WorktreeRuntimeOwnerState, worktreeId: string): boolean {
  return (
    getExecutionHostIdForWorktree(state, worktreeId) === LOCAL_EXECUTION_HOST_ID &&
    resolveExplicitWorktreeOperationRouteResult(state, worktreeId).kind !== 'ambiguous'
  )
}

/** Reject non-local or ambiguous multi-host frames before and after alias remapping. */
export function admitAndResolveLocalStructuredSessionSnapshot(
  state: WorktreeRuntimeOwnerState,
  rawSnapshot: RuntimeMobileSessionTabsResult,
  rawBatchWorktrees: ReadonlySet<string> | null,
  priorByWorktree: ReadonlyMap<string, StructuredSessionTabPublicationVersion>,
  options: { skipAliasRemap?: boolean; platform?: NodeJS.Platform } = {}
): RuntimeMobileSessionTabsResult | null {
  if (!isEligibleLocalWorktree(state, rawSnapshot.worktree)) {
    return null
  }
  const resolved = resolveIncomingLocalStructuredSessionSnapshot(
    state,
    rawSnapshot,
    rawBatchWorktrees,
    priorByWorktree,
    options
  )
  if (
    resolved.worktree !== rawSnapshot.worktree &&
    !isEligibleLocalWorktree(state, resolved.worktree)
  ) {
    return null
  }
  return resolved
}

/**
 * Synchronously re-project startup-restored structured chats that landed under a path alias before
 * catalog hydration finished. Batches placements and retractions into at most two store updates
 * (zero RPCs, zero PTY listings), carries retired epoch history onto canonical, and retires only
 * verified alias tabs.
 */
export function reconcileAliasedLocalStructuredSessionsAfterCatalogHydration(
  getState: () => WebSessionTabsSyncState & WorktreeRuntimeOwnerState,
  applySnapshots: (
    snapshots: readonly RuntimeMobileSessionTabsResult[],
    options?: {
      reacceptCurrentVersion?: boolean
      internalMigration?: boolean
      skipAliasRemap?: boolean
    }
  ) => void,
  platform: NodeJS.Platform = getRendererAppPlatform()
): void {
  const initialState = getState()
  const claimedCanonicals = new Set<string>()
  const candidates: {
    aliasId: string
    canonicalId: string
    prior: StructuredSessionTabPublicationVersion
    priorHistory: ReturnType<typeof localStructuredSessionEpochHistoryByWorktree.get>
    applied: RuntimeMobileSessionTabsResult
    expectedSessionIds: string[]
  }[] = []
  for (const [worktreeId, prior] of localStructuredSessionVersionByWorktree.entries()) {
    if (!isHeadlessStructuredSessionEpoch(prior.publicationEpoch) || !prior.applied) {
      continue
    }
    const canonicalId = resolveLocalStructuredSessionCatalogWorktreeId(
      initialState,
      worktreeId,
      platform
    )
    if (
      canonicalId === worktreeId ||
      localStructuredSessionVersionByWorktree.has(canonicalId) ||
      claimedCanonicals.has(canonicalId)
    ) {
      continue
    }
    const expectedSessionIds = prior.applied.tabs.flatMap((tab) =>
      tab.type === 'agent-session' ? [tab.sessionId] : []
    )
    if (expectedSessionIds.length === 0) {
      continue
    }
    claimedCanonicals.add(canonicalId)
    candidates.push({
      aliasId: worktreeId,
      canonicalId,
      prior,
      priorHistory: localStructuredSessionEpochHistoryByWorktree.get(worktreeId),
      applied: prior.applied,
      expectedSessionIds
    })
  }
  if (candidates.length === 0) {
    return
  }
  for (const { aliasId } of candidates) {
    localStructuredSessionVersionByWorktree.delete(aliasId)
    localStructuredSessionEpochHistoryByWorktree.delete(aliasId)
  }
  applySnapshots(
    candidates.map(({ applied }) => applied),
    { reacceptCurrentVersion: true, internalMigration: true }
  )
  const afterPlacement = getState()
  const retractions: RuntimeMobileSessionTabsRemovedResult[] = []
  for (const { aliasId, canonicalId, prior, priorHistory, expectedSessionIds } of candidates) {
    const placedSessionIds = new Set(
      (afterPlacement.unifiedTabsByWorktree[canonicalId] ?? [])
        .filter((tab) => tab.contentType === 'agent-session')
        .map((tab) => tab.entityId)
    )
    const allPlaced = expectedSessionIds.every((sessionId) => placedSessionIds.has(sessionId))
    if (!allPlaced) {
      localStructuredSessionVersionByWorktree.set(aliasId, prior)
      if (priorHistory) {
        localStructuredSessionEpochHistoryByWorktree.set(aliasId, priorHistory)
      }
      continue
    }
    if (priorHistory && priorHistory.retired.length > 0) {
      const canonicalHistory = localStructuredSessionEpochHistoryByWorktree.get(canonicalId)
      const retired = [
        ...new Set([...priorHistory.retired, ...(canonicalHistory?.retired ?? [])])
      ].slice(-8)
      localStructuredSessionEpochHistoryByWorktree.set(canonicalId, {
        current: canonicalHistory?.current ?? prior.publicationEpoch,
        retired
      })
    }
    retractions.push({
      worktree: aliasId,
      publicationEpoch: prior.publicationEpoch,
      snapshotVersion: prior.snapshotVersion + 1,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: [],
      removed: true
    })
  }
  if (retractions.length > 0) {
    applySnapshots(retractions, { internalMigration: true, skipAliasRemap: true })
    for (const { worktree } of retractions) {
      localStructuredSessionVersionByWorktree.delete(worktree)
      localStructuredSessionEpochHistoryByWorktree.delete(worktree)
    }
  }
}
