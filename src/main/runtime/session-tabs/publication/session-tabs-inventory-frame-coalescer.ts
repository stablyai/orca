// Coalesces overlapping full-inventory base-frame collections across concurrent initial subscribers
// and retains a cross-subscriber frame cache keyed by workspace and freshness token.

import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  assertActive,
  collectSlicedMobileSessionTabsFrames,
  finishWithBoundedSyncTail,
  runSlicedProjectionPass,
  waitUnlessAborted,
  type CachedSessionTabsFrame,
  type CollectedSessionTabsFrames,
  type SlicedBasePassResult,
  type SlicedFrameCollectionDeps
} from './collect-session-tabs-frames'
import {
  computeSessionTabsFreshnessEntry,
  freshnessTokensEqual,
  verifySessionTabsFrameCacheOracle,
  type SessionTabsFrameSliceContext
} from './session-tabs-frame-freshness'
import {
  canReuseSessionTabsWithSliceStamp,
  StoreWriteVersionTracker,
  type SessionTabsFreshnessMeta
} from './session-tabs-frame-slice-reuse'
import {
  captureSessionTabsSliceContext,
  createSessionTabsFreshnessDeps,
  type RuntimeSessionTabsFrameCollectorHost,
  type SessionTabsFrameCacheInputs
} from './session-tabs-frame-collector-context'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'

export type { RuntimeSessionTabsFrameCollectorHost, SessionTabsFrameCacheInputs }

export async function collectRuntimeSessionTabsFrames(
  coalescer: SessionTabsInventoryFrameCoalescer,
  host: RuntimeSessionTabsFrameCollectorHost,
  readSnapshots: () => Iterable<RuntimeMobileSessionTabsSnapshot>,
  includeAgentSenders: boolean,
  clientNavigationId: string | undefined,
  options?: { signal?: AbortSignal; redoOnChange?: boolean; coalesce?: boolean }
): Promise<CollectedSessionTabsFrames> {
  let sliceHost: RuntimeMobileSessionProjectionHost | undefined
  let sliceContext: SessionTabsFrameSliceContext | undefined
  const freshnessDeps = createSessionTabsFreshnessDeps(host)
  const ensureSliceContext = (): SessionTabsFrameSliceContext => {
    sliceContext ??= captureSessionTabsSliceContext(
      host,
      coalescer.readStoreWriteVersion(host.readStore())
    )
    return sliceContext
  }
  const readFreshnessEntry = (worktreeId: string) => {
    const snapshot = host.mobileSessionTabsByWorktree.get(worktreeId)
    return snapshot
      ? computeSessionTabsFreshnessEntry(snapshot, ensureSliceContext(), freshnessDeps)
      : undefined
  }
  const deps: Omit<SlicedFrameCollectionDeps, 'frameCache' | 'pruneFrameCache'> = {
    readSnapshots,
    readCurrentSnapshot: (worktreeId) => host.mobileSessionTabsByWorktree.get(worktreeId),
    readFreshnessToken: (worktreeId) => readFreshnessEntry(worktreeId)?.token,
    readFreshnessEntry,
    canReuseCachedFrame: (snapshot, cached) => {
      const ctx = ensureSliceContext()
      if (!ctx.sliceStamp) {
        return false
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: meta was created by computeSessionTabsFreshnessEntry.
      const meta = cached.meta as SessionTabsFreshnessMeta | undefined
      return canReuseSessionTabsWithSliceStamp(
        meta,
        snapshot,
        {
          livePtyWorktrees: ctx.livePtyWorktrees,
          hasProviderSnapshotFallback: ctx.hasProviderSnapshotFallback,
          sliceStamp: ctx.sliceStamp
        },
        freshnessDeps
      )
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
      sliceContext = captureSessionTabsSliceContext(
        host,
        coalescer.readStoreWriteVersion(host.readStore())
      )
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
  private readonly storeWrites = new StoreWriteVersionTracker()
  private inFlight: SharedInFlightCollection | null = null

  readStoreWriteVersion(
    store: { onStateWritten?: (listener: () => void) => () => void } | null
  ): number | undefined {
    return this.storeWrites.read(store)
  }

  async collect(
    deps: Omit<SlicedFrameCollectionDeps, 'frameCache' | 'pruneFrameCache'>
  ): Promise<CollectedSessionTabsFrames> {
    assertActive(deps.signal)
    if (deps.waitBeforeCollect) {
      await waitUnlessAborted(deps.waitBeforeCollect(), deps.signal)
      assertActive(deps.signal)
    }
    const callerStartSequence = deps.readChangeSequence()
    const { result: shared, joinedExisting } = await this.joinOrStartSharedPass(deps)
    assertActive(deps.signal)
    const fullDeps = { ...deps, frameCache: this.frameCache, pruneFrameCache: true }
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
