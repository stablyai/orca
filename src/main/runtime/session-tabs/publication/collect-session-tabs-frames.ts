import { yieldToEventLoop } from '../../../../shared/concurrency/event-loop-yield'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const FRAME_SLICE_BUDGET_MS = 8

export type SlicedFrameCollectionDeps = {
  readSnapshots: () => Iterable<RuntimeMobileSessionTabsSnapshot>
  readChangeSequence: () => number
  projectFrame: (snapshot: RuntimeMobileSessionTabsSnapshot) => RuntimeMobileSessionTabsResult
  finalize: (frames: RuntimeMobileSessionTabsResult[]) => RuntimeMobileSessionTabsResult[]
  withSyncTail: <T>(consume: () => T extends PromiseLike<unknown> ? never : T) => Promise<T> | T
  signal?: AbortSignal
  redoOnChange?: boolean
}

function assertActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('client_disconnected')
  }
}

export async function collectSlicedMobileSessionTabsFrames(
  deps: SlicedFrameCollectionDeps
): Promise<{ snapshots: RuntimeMobileSessionTabsResult[]; changeSequence: number }> {
  assertActive(deps.signal)
  const startSequence = deps.readChangeSequence()
  const snapshotList = [...deps.readSnapshots()]
  const projected: RuntimeMobileSessionTabsResult[] = []
  let sliceStart = performance.now()
  for (let index = 0; index < snapshotList.length; index += 1) {
    projected.push(deps.projectFrame(snapshotList[index]))
    if (
      index + 1 < snapshotList.length &&
      performance.now() - sliceStart >= FRAME_SLICE_BUDGET_MS
    ) {
      await yieldToEventLoop()
      assertActive(deps.signal)
      sliceStart = performance.now()
    }
  }
  return await deps.withSyncTail(() => {
    assertActive(deps.signal)
    const didRedo = Boolean(deps.redoOnChange) && deps.readChangeSequence() !== startSequence
    const baseFrames = didRedo
      ? [...deps.readSnapshots()].map((snapshot) => deps.projectFrame(snapshot))
      : projected
    return {
      snapshots: deps.finalize(baseFrames),
      changeSequence: didRedo ? deps.readChangeSequence() : startSequence
    }
  })
}
