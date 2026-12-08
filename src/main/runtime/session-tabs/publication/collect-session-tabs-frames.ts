import { yieldToEventLoop } from '../../../../shared/concurrency/event-loop-yield'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const FRAME_SLICE_BUDGET_MS = 8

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
}

function assertActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('client_disconnected')
  }
}

function waitUnlessAborted(pending: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return pending.then(() => undefined)
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('client_disconnected'))
    signal.addEventListener('abort', onAbort, { once: true })
    void pending.then(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export async function collectSlicedMobileSessionTabsFrames(
  deps: SlicedFrameCollectionDeps
): Promise<{ snapshots: RuntimeMobileSessionTabsResult[]; changeSequence: number }> {
  assertActive(deps.signal)
  if (deps.waitBeforeCollect) {
    await waitUnlessAborted(deps.waitBeforeCollect(), deps.signal)
    assertActive(deps.signal)
  }
  const startSequence = deps.readChangeSequence()
  const snapshotList = [...deps.readSnapshots()]
  const projected: RuntimeMobileSessionTabsResult[] = []
  const projectedByWorktree = new Map<
    string,
    {
      snapshot: RuntimeMobileSessionTabsSnapshot
      token: unknown
      frame: RuntimeMobileSessionTabsResult
    }
  >()
  deps.beginSlice?.()
  let sliceStart = performance.now()
  for (let index = 0; index < snapshotList.length; index += 1) {
    const snapshot = snapshotList[index]
    const wasCurrent =
      Boolean(deps.redoOnChange) && deps.readCurrentSnapshot(snapshot.worktree) === snapshot
    const frame = deps.projectFrame(snapshot)
    projected.push(frame)
    if (wasCurrent) {
      const settled = deps.readCurrentSnapshot(snapshot.worktree)
      const token = deps.readFreshnessToken(snapshot.worktree)
      if (settled && token !== undefined) {
        projectedByWorktree.set(snapshot.worktree, { snapshot: settled, token, frame })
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
  const releaseProjected = (): void => {
    projected.length = 0
    projectedByWorktree.clear()
  }
  deps.signal?.addEventListener('abort', releaseProjected, { once: true })
  try {
    return await deps.withSyncTail(() => {
      deps.signal?.removeEventListener('abort', releaseProjected)
      assertActive(deps.signal)
      const didRedo = Boolean(deps.redoOnChange) && deps.readChangeSequence() !== startSequence
      if (didRedo) {
        deps.beginSlice?.()
      }
      const baseFrames = didRedo
        ? [...deps.readSnapshots()].map((snapshot) => {
            const cached = projectedByWorktree.get(snapshot.worktree)
            const token = deps.readFreshnessToken(snapshot.worktree)
            return cached &&
              cached.snapshot === snapshot &&
              token !== undefined &&
              cached.token === token
              ? cached.frame
              : deps.projectFrame(snapshot)
          })
        : projected
      return {
        snapshots: deps.finalize(baseFrames),
        changeSequence: didRedo ? deps.readChangeSequence() : startSequence
      }
    })
  } finally {
    deps.signal?.removeEventListener('abort', releaseProjected)
    projectedByWorktree.clear()
  }
}
