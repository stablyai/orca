import { yieldToEventLoop } from '../../../../shared/concurrency/event-loop-yield'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const FRAME_SLICE_BUDGET_MS = 8
/** Bound synchronous re-projection inside `withSyncTail` so bulk mutations catch up in sliced passes instead of blocking the event loop. */
export const MAX_SYNC_TAIL_REPROJECTS = 16
const MAX_SLICED_REDO_PASSES = 3

export type CachedSessionTabsFrame = {
  snapshot: RuntimeMobileSessionTabsSnapshot
  token: unknown
  frame: RuntimeMobileSessionTabsResult
}

export type SlicedFrameCollectionDeps = {
  readSnapshots: () => Iterable<RuntimeMobileSessionTabsSnapshot>
  readCurrentSnapshot: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
  readFreshnessToken: (worktreeId: string) => unknown
  readChangeSequence: () => number
  projectFrame: (snapshot: RuntimeMobileSessionTabsSnapshot) => RuntimeMobileSessionTabsResult
  /** Invoked at the start of each synchronous projection slice and sync tail so batch caches stay fresh across yields. */
  beginSlice?: () => void
  finalize: (frames: RuntimeMobileSessionTabsResult[]) => RuntimeMobileSessionTabsResult[]
  waitBeforeCollect?: () => Promise<unknown>
  withSyncTail: <T>(consume: () => T extends PromiseLike<unknown> ? never : T) => Promise<T> | T
  signal?: AbortSignal
  redoOnChange?: boolean
  /** Optional cross-subscriber cache reused by workspace and freshness token across initial subscribers. */
  frameCache?: Map<string, CachedSessionTabsFrame>
  /** Equality predicate for freshness tokens (defaults to `Object.is`). */
  tokensEqual?: (left: unknown, right: unknown) => boolean
  /** Optional layout-cache oracle check invoked on cross-subscriber cache hits in test/e2e. */
  verifyCachedFrame?: (
    snapshot: RuntimeMobileSessionTabsSnapshot,
    cachedFrame: RuntimeMobileSessionTabsResult
  ) => void
  /** Prune deleted worktrees from `frameCache` after a complete pass. */
  pruneFrameCache?: boolean
}

export function assertActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('client_disconnected')
  }
}

export function waitUnlessAborted<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return pending
  }
  if (signal.aborted) {
    return Promise.reject(new Error('client_disconnected'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('client_disconnected'))
    signal.addEventListener('abort', onAbort, { once: true })
    void pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

function matchesCachedEntry(
  cached: CachedSessionTabsFrame | undefined,
  snapshot: RuntimeMobileSessionTabsSnapshot,
  token: unknown,
  tokensEqual: (left: unknown, right: unknown) => boolean
): cached is CachedSessionTabsFrame {
  return (
    cached !== undefined &&
    cached.snapshot === snapshot &&
    token !== undefined &&
    tokensEqual(cached.token, token)
  )
}

function pruneStaleCacheEntries(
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

export type SlicedBasePassResult = {
  projected: RuntimeMobileSessionTabsResult[]
  changeSequence: number
}

export async function runSlicedProjectionPass(
  deps: Pick<
    SlicedFrameCollectionDeps,
    | 'readSnapshots'
    | 'readCurrentSnapshot'
    | 'readFreshnessToken'
    | 'readChangeSequence'
    | 'projectFrame'
    | 'beginSlice'
    | 'signal'
    | 'redoOnChange'
    | 'frameCache'
    | 'tokensEqual'
    | 'verifyCachedFrame'
    | 'pruneFrameCache'
  >,
  projectedByWorktree: Map<string, CachedSessionTabsFrame>
): Promise<SlicedBasePassResult> {
  const tokensEqual = deps.tokensEqual ?? Object.is
  const passSequence = deps.readChangeSequence()
  const snapshotList = [...deps.readSnapshots()]
  const projected: RuntimeMobileSessionTabsResult[] = []
  const shouldStoreLocal = Boolean(deps.redoOnChange)
  const sharedCache = deps.frameCache
  deps.beginSlice?.()
  let sliceStart = performance.now()
  for (let index = 0; index < snapshotList.length; index += 1) {
    const snapshot = snapshotList[index]!
    const localCached = projectedByWorktree.get(snapshot.worktree)
    const sharedCached = !localCached ? sharedCache?.get(snapshot.worktree) : undefined
    const cached = localCached ?? sharedCached
    const token = cached !== undefined ? deps.readFreshnessToken(snapshot.worktree) : undefined
    if (matchesCachedEntry(cached, snapshot, token, tokensEqual)) {
      if (sharedCached && !localCached) {
        deps.verifyCachedFrame?.(snapshot, cached.frame)
        if (shouldStoreLocal) {
          projectedByWorktree.set(snapshot.worktree, cached)
        }
      }
      projected.push(cached.frame)
    } else {
      const wasCurrent =
        (shouldStoreLocal || sharedCache !== undefined) &&
        deps.readCurrentSnapshot(snapshot.worktree) === snapshot
      const frame = deps.projectFrame(snapshot)
      projected.push(frame)
      if (wasCurrent) {
        const settled = deps.readCurrentSnapshot(snapshot.worktree)
        const settledToken = deps.readFreshnessToken(snapshot.worktree)
        if (settled && settledToken !== undefined) {
          const entry: CachedSessionTabsFrame = {
            snapshot: settled,
            token: settledToken,
            frame
          }
          if (shouldStoreLocal) {
            projectedByWorktree.set(snapshot.worktree, entry)
          }
          sharedCache?.set(snapshot.worktree, entry)
        } else {
          sharedCache?.delete(snapshot.worktree)
        }
      }
    }
    if (
      index + 1 < snapshotList.length &&
      performance.now() - sliceStart >= FRAME_SLICE_BUDGET_MS
    ) {
      await yieldToEventLoop()
      assertActive(deps.signal)
      deps.beginSlice?.()
      sliceStart = performance.now()
    }
  }
  if (sharedCache && deps.pruneFrameCache) {
    pruneStaleCacheEntries(sharedCache, snapshotList)
  }
  return { projected, changeSequence: passSequence }
}

export type CollectedSessionTabsFrames = {
  snapshots: RuntimeMobileSessionTabsResult[]
  changeSequence: number
  provenCurrent: boolean
}

export async function finishWithBoundedSyncTail(
  deps: SlicedFrameCollectionDeps,
  initialPass: SlicedBasePassResult,
  projectedByWorktree: Map<string, CachedSessionTabsFrame>
): Promise<CollectedSessionTabsFrames> {
  const tokensEqual = deps.tokensEqual ?? Object.is
  let pass = initialPass
  let redoPass = 0

  // Bound the synchronous tail: catch up in sliced passes outside withSyncTail when mutations landed during slicing.
  while (
    deps.redoOnChange &&
    deps.readChangeSequence() !== pass.changeSequence &&
    redoPass < MAX_SLICED_REDO_PASSES
  ) {
    assertActive(deps.signal)
    redoPass += 1
    pass = await runSlicedProjectionPass(deps, projectedByWorktree)
  }

  const releaseProjected = (): void => {
    pass.projected.length = 0
    projectedByWorktree.clear()
  }
  deps.signal?.addEventListener('abort', releaseProjected, { once: true })
  try {
    while (true) {
      type TailOutcome = { retry: true } | { retry: false; result: CollectedSessionTabsFrames }
      const finish = (
        frames: RuntimeMobileSessionTabsResult[],
        changeSequence: number,
        provenCurrent = true
      ): TailOutcome => {
        deps.signal?.removeEventListener('abort', releaseProjected)
        return {
          retry: false,
          result: { snapshots: deps.finalize(frames), changeSequence, provenCurrent }
        }
      }
      const outcome = await deps.withSyncTail<TailOutcome>(() => {
        assertActive(deps.signal)
        const didRedo =
          Boolean(deps.redoOnChange) && deps.readChangeSequence() !== pass.changeSequence
        if (!didRedo) {
          return finish(pass.projected, pass.changeSequence)
        }
        deps.beginSlice?.()
        const currentSnapshots = [...deps.readSnapshots()]
        const baseFrames: (RuntimeMobileSessionTabsResult | undefined)[] = Array.from({
          length: currentSnapshots.length
        })
        const missIndices: number[] = []
        for (let i = 0; i < currentSnapshots.length; i += 1) {
          const snapshot = currentSnapshots[i]!
          const localCached = projectedByWorktree.get(snapshot.worktree)
          const sharedCached = !localCached ? deps.frameCache?.get(snapshot.worktree) : undefined
          const cached = localCached ?? sharedCached
          const token =
            cached !== undefined ? deps.readFreshnessToken(snapshot.worktree) : undefined
          if (matchesCachedEntry(cached, snapshot, token, tokensEqual)) {
            if (sharedCached && !localCached) {
              deps.verifyCachedFrame?.(snapshot, cached.frame)
            }
            baseFrames[i] = cached.frame
          } else {
            missIndices.push(i)
          }
        }
        if (missIndices.length > MAX_SYNC_TAIL_REPROJECTS) {
          if (redoPass < MAX_SLICED_REDO_PASSES) {
            return { retry: true }
          }
          // Under sustained churn, keep the sync tail bounded, drop removed worktrees, and do not certify current.
          const priorByWorktree = new Map(pass.projected.map((frame) => [frame.worktree, frame]))
          const boundedFrames = currentSnapshots.flatMap((s, i) => {
            const frame = baseFrames[i] ?? priorByWorktree.get(s.worktree)
            return frame ? [frame] : []
          })
          return finish(boundedFrames, pass.changeSequence, false)
        }
        for (const missIndex of missIndices) {
          const snapshot = currentSnapshots[missIndex]!
          const frame = deps.projectFrame(snapshot)
          baseFrames[missIndex] = frame
          const settled = deps.readCurrentSnapshot(snapshot.worktree)
          const settledToken = deps.readFreshnessToken(snapshot.worktree)
          if (settled && settledToken !== undefined) {
            deps.frameCache?.set(snapshot.worktree, {
              snapshot: settled,
              token: settledToken,
              frame
            })
          } else {
            deps.frameCache?.delete(snapshot.worktree)
          }
        }
        if (deps.frameCache && deps.pruneFrameCache) {
          pruneStaleCacheEntries(deps.frameCache, currentSnapshots)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every slot is filled from cache or missIndices.
        return finish(baseFrames as RuntimeMobileSessionTabsResult[], deps.readChangeSequence())
      })
      if (!outcome.retry) {
        return outcome.result
      }
      assertActive(deps.signal)
      redoPass += 1
      pass = await runSlicedProjectionPass(deps, projectedByWorktree)
    }
  } finally {
    deps.signal?.removeEventListener('abort', releaseProjected)
    projectedByWorktree.clear()
  }
}

export async function collectSlicedMobileSessionTabsFrames(
  deps: SlicedFrameCollectionDeps
): Promise<CollectedSessionTabsFrames> {
  assertActive(deps.signal)
  if (deps.waitBeforeCollect) {
    await waitUnlessAborted(deps.waitBeforeCollect(), deps.signal)
    assertActive(deps.signal)
  }
  const projectedByWorktree = new Map<string, CachedSessionTabsFrame>()
  const pass = await runSlicedProjectionPass(deps, projectedByWorktree)
  return await finishWithBoundedSyncTail(deps, pass, projectedByWorktree)
}
