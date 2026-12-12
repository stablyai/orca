// Coalesces overlapping full-inventory base-frame collections across concurrent initial subscribers
// and retains a cross-subscriber frame cache keyed by workspace and freshness token.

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
import {
  assertActive,
  collectSlicedMobileSessionTabsFrames,
  finishWithBoundedSyncTail,
  runSlicedProjectionPass,
  waitUnlessAborted,
  type CachedSessionTabsFrame,
  type SlicedBasePassResult,
  type SlicedFrameCollectionDeps
} from './collect-session-tabs-frames'
import {
  computeSessionTabsFreshnessToken,
  freshnessTokensEqual,
  verifySessionTabsFrameCacheOracle,
  type SessionTabsFrameFreshnessDeps,
  type SessionTabsFrameSliceContext
} from './session-tabs-frame-freshness'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { OrcaRuntimeWithRuntimeId } from '../../construction/runtime-identity-state'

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
  } | null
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

function captureSliceContext(
  host: RuntimeSessionTabsFrameCollectorHost
): SessionTabsFrameSliceContext {
  const store = host.readStore()
  return {
    graphStatus: host.readGraphStatus(),
    authoritativeWindowId: host.readAuthoritativeWindowId(),
    rendererGeneration: host.readRendererGeneration(),
    hostTerminalTheme: host.frameCacheInputs.readHostMobileTerminalTheme(),
    bots: store?.getBots?.(),
    teammateHomesSession: store?.hasWorkspaceSessionHost?.(TEAMMATE_HOMES_SESSION_PARTITION)
      ? store.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION)
      : null,
    ownedWorkspaces: startedMainTerminalSurfaces(host.runtime)?.ownedWorkspaces() ?? null,
    livePtyWorktrees: host.frameCacheInputs.readLivePtyWorktrees(),
    hasProviderSnapshotFallback:
      !host.getAgentProviderSessionRowsForPaneFn && Boolean(host.getAgentProviderSessionSnapshotFn),
    structuredStore: getStructuredAgentSessionHost()?.deps?.store ?? null
  }
}

function createFreshnessDeps(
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

export async function collectRuntimeSessionTabsFrames(
  coalescer: SessionTabsInventoryFrameCoalescer,
  host: RuntimeSessionTabsFrameCollectorHost,
  readSnapshots: () => Iterable<RuntimeMobileSessionTabsSnapshot>,
  includeAgentSenders: boolean,
  clientNavigationId: string | undefined,
  options?: { signal?: AbortSignal; redoOnChange?: boolean; coalesce?: boolean }
): Promise<{ snapshots: RuntimeMobileSessionTabsResult[]; changeSequence: number }> {
  let sliceHost: RuntimeMobileSessionProjectionHost | undefined
  let sliceContext: SessionTabsFrameSliceContext | undefined
  const freshnessDeps = createFreshnessDeps(host)
  const deps: Omit<SlicedFrameCollectionDeps, 'frameCache' | 'pruneFrameCache'> = {
    readSnapshots,
    readCurrentSnapshot: (worktreeId) => host.mobileSessionTabsByWorktree.get(worktreeId),
    readFreshnessToken: (worktreeId) => {
      const snapshot = host.mobileSessionTabsByWorktree.get(worktreeId)
      if (!snapshot) {
        return undefined
      }
      sliceContext ??= captureSliceContext(host)
      return computeSessionTabsFreshnessToken(snapshot, sliceContext, freshnessDeps)
    },
    tokensEqual: freshnessTokensEqual,
    verifyCachedFrame: host.frameCacheInputs.canVerifyOracle
      ? (snapshot, cachedFrame) => {
          verifySessionTabsFrameCacheOracle({
            worktreeId: snapshot.worktree,
            totalWorktrees: host.mobileSessionTabsByWorktree.size,
            cachedFrame,
            recompute: () => host.frameCacheInputs.projectFresh(snapshot, sliceHost)
          })
        }
      : undefined,
    readChangeSequence: () => host.readChangeSequence(),
    beginSlice: () => {
      sliceHost = host.getMobileSessionProjectionHost()
      sliceContext = captureSliceContext(host)
    },
    projectFrame: (snapshot) => host.toMobileSessionTabsResult(snapshot, sliceHost),
    finalize: (baseFrames) => {
      let senderScope: ReturnType<typeof host.senders.buildForFramePass> | undefined
      try {
        const frames = includeAgentSenders
          ? baseFrames.map((result) => {
              senderScope ??= host.senders.buildForFramePass()
              return { ...result, agentSenderAssociations: senderScope(result.worktree) }
            })
          : baseFrames
        return host.projectSessionTabsCensus(frames, clientNavigationId, includeAgentSenders)
      } finally {
        if (senderScope) {
          host.releaseAgentSenderHistoryIfUnobserved()
        }
      }
    },
    waitBeforeCollect: includeAgentSenders
      ? () => host.senders.withPreparedPublication(() => undefined, false)
      : undefined,
    withSyncTail: (consume) =>
      includeAgentSenders ? host.senders.withPreparedPublication(consume) : consume(),
    signal: options?.signal,
    redoOnChange: options?.redoOnChange
  }
  return options?.coalesce
    ? await coalescer.collect(deps)
    : await collectSlicedMobileSessionTabsFrames({ ...deps, frameCache: coalescer.frameCache })
}

type SharedInFlightCollection = {
  readonly controller: AbortController
  readonly promise: Promise<SlicedBasePassResult>
  waiters: number
}

export class SessionTabsInventoryFrameCoalescer {
  readonly frameCache = new Map<string, CachedSessionTabsFrame>()
  private inFlight: SharedInFlightCollection | null = null

  async collect(
    deps: Omit<SlicedFrameCollectionDeps, 'frameCache' | 'pruneFrameCache'>
  ): Promise<{ snapshots: RuntimeMobileSessionTabsResult[]; changeSequence: number }> {
    assertActive(deps.signal)
    if (deps.waitBeforeCollect) {
      await waitUnlessAborted(deps.waitBeforeCollect(), deps.signal)
      assertActive(deps.signal)
    }
    const callerStartSequence = deps.readChangeSequence()
    const { result: shared, joinedExisting } = await this.joinOrStartSharedPass(deps)
    assertActive(deps.signal)
    const fullDeps: SlicedFrameCollectionDeps = {
      ...deps,
      frameCache: this.frameCache,
      pruneFrameCache: true
    }
    const projectedByWorktree = new Map<string, CachedSessionTabsFrame>()
    // Revalidate already-projected workspaces for late joiners (owed versions and uncacheable live frames).
    const pass: SlicedBasePassResult =
      !joinedExisting && shared.changeSequence >= callerStartSequence
        ? { projected: [...shared.projected], changeSequence: shared.changeSequence }
        : await runSlicedProjectionPass(fullDeps, projectedByWorktree)
    return await finishWithBoundedSyncTail(fullDeps, pass, projectedByWorktree)
  }

  private async joinOrStartSharedPass(
    deps: Omit<SlicedFrameCollectionDeps, 'frameCache' | 'pruneFrameCache'>
  ): Promise<{ result: SlicedBasePassResult; joinedExisting: boolean }> {
    let entry = this.inFlight
    const joinedExisting = Boolean(entry && !entry.controller.signal.aborted)
    if (!joinedExisting) {
      const controller = new AbortController()
      const sharedLocal = new Map<string, CachedSessionTabsFrame>()
      const created: SharedInFlightCollection = {
        controller,
        waiters: 0,
        promise: runSlicedProjectionPass(
          {
            ...deps,
            signal: controller.signal,
            redoOnChange: false,
            frameCache: this.frameCache,
            pruneFrameCache: true
          },
          sharedLocal
        ).finally(() => {
          sharedLocal.clear()
          if (this.inFlight === created) {
            this.inFlight = null
          }
        })
      }
      void created.promise.catch(() => undefined)
      this.inFlight = created
      entry = created
    }
    const active = entry!
    active.waiters += 1
    let settledWaiter = false
    const releaseWaiter = (): void => {
      if (settledWaiter) {
        return
      }
      settledWaiter = true
      active.waiters -= 1
      if (active.waiters <= 0) {
        if (this.inFlight === active) {
          this.inFlight = null
        }
        active.controller.abort()
      }
    }
    const onAbort = (): void => releaseWaiter()
    deps.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      return { result: await waitUnlessAborted(active.promise, deps.signal), joinedExisting }
    } finally {
      deps.signal?.removeEventListener('abort', onAbort)
      releaseWaiter()
    }
  }
}
