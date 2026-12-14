// Cache matching, freshness entry helpers, and slice context builders for session-tabs frame collection.

import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { endedByUser } from '../../../agent-hooks/server/pane-agent-identity'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { OrcaRuntimeWithRuntimeId } from '../../construction/runtime-identity-state'
import type {
  SessionTabsFrameFreshnessDeps,
  SessionTabsFrameSliceContext
} from './session-tabs-frame-freshness'
import type { SessionTabsSliceStamp } from './session-tabs-frame-slice-reuse'

export type CachedSessionTabsFrame = {
  snapshot: RuntimeMobileSessionTabsSnapshot
  token: unknown
  frame: RuntimeMobileSessionTabsResult
  meta?: unknown
}

export type FreshnessReadResult = {
  readonly token: unknown
  readonly meta?: unknown
}

export type SessionTabsFrameCacheInputs = {
  readonly readHostMobileTerminalTheme: () => unknown
  readonly readLivePtyWorktrees: () => ReadonlySet<string>
  readonly savedWorkspaceTabsForWorktree: (worktreeId: string) => unknown
  readonly projectFresh: (
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectionHost?: RuntimeMobileSessionProjectionHost
  ) => RuntimeMobileSessionTabsResult
  readonly canVerifyOracle: boolean
}

export type RuntimeSessionTabsFrameCollectorHost = {
  readonly runtime: OrcaRuntimeWithRuntimeId
  readonly readGraphStatus: () => string
  readonly readAuthoritativeWindowId: () => number | null
  readonly readRendererGeneration: () => string | null
  readonly readStore: () => {
    getBots?: () => unknown
    hasWorkspaceSessionHost?: (hostId?: string | null) => boolean
    getWorkspaceSession?: (hostId?: string | null) => unknown
    onStateWritten?: (listener: () => void) => () => void
  } | null
  readonly readTerminalIdentityRevision?: () => number
  readonly readAgentStatusVersion?: () => string | undefined
  readonly hasCustomPaneAgentIdentity?: boolean
  readonly tabs: ReadonlyMap<string, RuntimeSyncedTab>
  readonly leaves: ReadonlyMap<string, RuntimeLeafRecord>
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly readPtyAvailability: (ptyId: string) => boolean | null
  readonly mobileSessionTabsByWorktree: {
    readonly size: number
    get: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
    hasOwedVersion: (worktreeId: string) => boolean
    deliverySource: (worktreeId: string) => unknown
  }
  readonly readChangeSequence: () => number
  readonly acceptedRendererMobileSnapshotByWorktree: ReadonlyMap<string, unknown>
  readonly getAgentProviderSessionRowsForPaneFn?:
    | ((paneKey: string) => AgentStatusIpcPayload[] | undefined)
    | null
  readonly getAgentProviderSessionSnapshotFn?: (() => AgentStatusIpcPayload[]) | null
  readonly publicPaneStatusFn?:
    | ((paneKey: string, terminalHandle: string | null) => AgentStatusIpcPayload[])
    | null
  readonly frameCacheInputs: SessionTabsFrameCacheInputs
  readonly getLeafKey: (tabId: string, leafId: string) => string
  readonly getUnpersistedTrackedTitleForPty: (ptyId: string | null) => string | null
  readonly getPtyTitleDisplayClear: (ptyId: string | null) => unknown
  readonly readPaneAgentIdentity: (paneKey: string) => Parameters<typeof endedByUser>[0]
  readonly getListedBrowserTabsByPageId: (worktreeId: string) => ReadonlyMap<string, unknown>
  readonly getMobileSessionProjectionHost: () => RuntimeMobileSessionProjectionHost
  readonly toMobileSessionTabsResult: (
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectionHost?: RuntimeMobileSessionProjectionHost
  ) => RuntimeMobileSessionTabsResult
  readonly senders: {
    buildForFramePass: () => (
      worktreeId: string
    ) => RuntimeMobileSessionTabsResult['agentSenderAssociations']
    withPreparedPublication: <T>(
      consume: () => T extends PromiseLike<unknown> ? never : T,
      prepare?: boolean
    ) => Promise<T>
  }
  readonly projectSessionTabsCensus: (
    frames: readonly RuntimeMobileSessionTabsResult[],
    clientNavigationId: string | undefined,
    includeAgentSenders?: boolean
  ) => RuntimeMobileSessionTabsResult[]
  readonly releaseAgentSenderHistoryIfUnobserved: () => void
}

export function readFreshnessResult(
  deps: {
    readFreshnessToken: (worktreeId: string) => unknown
    readFreshnessEntry?: (worktreeId: string) => FreshnessReadResult | undefined
  },
  worktreeId: string
): FreshnessReadResult | undefined {
  if (deps.readFreshnessEntry) {
    return deps.readFreshnessEntry(worktreeId)
  }
  const token = deps.readFreshnessToken(worktreeId)
  return token !== undefined ? { token } : undefined
}

export function matchCachedSessionTabsFrame(
  deps: {
    readFreshnessToken: (worktreeId: string) => unknown
    readFreshnessEntry?: (worktreeId: string) => FreshnessReadResult | undefined
    canReuseCachedFrame?: (
      snapshot: RuntimeMobileSessionTabsSnapshot,
      cached: CachedSessionTabsFrame
    ) => boolean
    verifyCachedFrame?: (
      snapshot: RuntimeMobileSessionTabsSnapshot,
      cachedFrame: RuntimeMobileSessionTabsResult
    ) => void
  },
  snapshot: RuntimeMobileSessionTabsSnapshot,
  cached: CachedSessionTabsFrame | undefined,
  tokensEqual: (left: unknown, right: unknown) => boolean
): boolean {
  if (cached === undefined || cached.snapshot !== snapshot) {
    return false
  }
  if (deps.canReuseCachedFrame?.(snapshot, cached)) {
    deps.verifyCachedFrame?.(snapshot, cached.frame)
    return true
  }
  const fresh = readFreshnessResult(deps, snapshot.worktree)
  if (!fresh || fresh.token === undefined || !tokensEqual(cached.token, fresh.token)) {
    return false
  }
  if (fresh.meta !== undefined) {
    cached.meta = fresh.meta
  }
  deps.verifyCachedFrame?.(snapshot, cached.frame)
  return true
}

export function pruneStaleSessionTabsCacheEntries(
  frameCache: Map<string, CachedSessionTabsFrame>,
  snapshotList: readonly RuntimeMobileSessionTabsSnapshot[]
): void {
  if (frameCache.size <= snapshotList.length) {
    return
  }
  const present = new Set<string>()
  for (const snapshot of snapshotList) {
    present.add(snapshot.worktree)
  }
  for (const key of frameCache.keys()) {
    if (!present.has(key)) {
      frameCache.delete(key)
    }
  }
}

export function captureSessionTabsSliceContext(
  host: RuntimeSessionTabsFrameCollectorHost,
  storeWriteVersion: number | undefined
): SessionTabsFrameSliceContext {
  const store = host.readStore()
  const graphStatus = host.readGraphStatus()
  const authoritativeWindowId = host.readAuthoritativeWindowId()
  const rendererGeneration = host.readRendererGeneration()
  const hostTerminalTheme = host.frameCacheInputs.readHostMobileTerminalTheme()
  const bots = store?.getBots?.()
  const teammateHomesSession = store?.hasWorkspaceSessionHost?.(TEAMMATE_HOMES_SESSION_PARTITION)
    ? store.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION)
    : null
  const ownedWorkspaces = startedMainTerminalSurfaces(host.runtime)?.ownedWorkspaces() ?? null
  const structuredStore = getStructuredAgentSessionHost()?.deps?.store ?? null
  const hasAnyStatusReader = Boolean(
    host.getAgentProviderSessionRowsForPaneFn ||
    host.publicPaneStatusFn ||
    host.hasCustomPaneAgentIdentity
  )
  const agentStatusVersion = hasAnyStatusReader ? host.readAgentStatusVersion?.() : 'none'
  const sliceStamp: SessionTabsSliceStamp = {
    graphStatus,
    authoritativeWindowId,
    rendererGeneration,
    hostTerminalTheme,
    bots,
    teammateHomesSession,
    ownedWorkspaces,
    terminalIdentityRevision: host.readTerminalIdentityRevision?.(),
    replicaPoolVersion: windowStatusReplicaPool(host.runtime).version,
    agentStatusVersion,
    storeWriteVersion,
    structuredStoreRevision: structuredStore ? structuredStore.stateRevision?.() : null
  }
  return {
    graphStatus,
    authoritativeWindowId,
    rendererGeneration,
    hostTerminalTheme,
    bots,
    teammateHomesSession,
    ownedWorkspaces,
    livePtyWorktrees: host.frameCacheInputs.readLivePtyWorktrees(),
    hasProviderSnapshotFallback:
      !host.getAgentProviderSessionRowsForPaneFn && Boolean(host.getAgentProviderSessionSnapshotFn),
    sliceStamp,
    structuredStore
  }
}

export function createSessionTabsFreshnessDeps(
  host: RuntimeSessionTabsFrameCollectorHost
): SessionTabsFrameFreshnessDeps {
  return {
    hasOwedVersion: (worktreeId) => host.mobileSessionTabsByWorktree.hasOwedVersion(worktreeId),
    deliverySource: (worktreeId) => host.mobileSessionTabsByWorktree.deliverySource(worktreeId),
    tabs: host.tabs,
    leaves: host.leaves,
    ptysById: host.ptysById,
    getLeafKey: (tabId, leafId) => host.getLeafKey(tabId, leafId),
    getPtyAvailability: (ptyId) => host.readPtyAvailability(ptyId),
    getRendererStatusState: (paneKey) => windowStatusReplicaPool(host.runtime).paneState(paneKey),
    getProviderSessionRows: (paneKey) => host.getAgentProviderSessionRowsForPaneFn?.(paneKey),
    providerRowsIncludePublicStatus: Boolean(
      host.readAgentStatusVersion && host.getAgentProviderSessionRowsForPaneFn
    ),
    getStatusRows: (paneKey, terminalHandle) =>
      host.publicPaneStatusFn?.(paneKey, terminalHandle) ?? [],
    getTrackedTitle: (ptyId) => host.getUnpersistedTrackedTitleForPty(ptyId),
    getTitleDisplayClear: (ptyId) => host.getPtyTitleDisplayClear(ptyId),
    isPaneResumeRetired: (paneKey) => endedByUser(host.readPaneAgentIdentity(paneKey)),
    hasLiveBrowserTabs: (worktreeId) => host.getListedBrowserTabsByPageId(worktreeId).size > 0,
    getSavedWorkspaceTabs: (worktreeId) =>
      host.frameCacheInputs.savedWorkspaceTabsForWorktree(worktreeId),
    getAcceptedRendererSnapshot: (worktreeId) =>
      host.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)
  }
}
