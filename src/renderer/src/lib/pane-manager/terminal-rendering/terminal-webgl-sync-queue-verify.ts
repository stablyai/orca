import {
  queuedByTerminal,
  setTerminalOutputSyncCancelHook,
  type QueueEntry
} from '../terminal-output/pane-terminal-output-queue-registry'
import {
  PARSE_GROUND,
  advanceUntilGroundState,
  cloneSyncScanState,
  createSyncScanState,
  scanStringForSyncOpen,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'

const DEFERRED_QUEUE_SLICE_CHARS = 16_384

const deferredQueueTimers = new WeakMap<QueueEntry, ReturnType<typeof setTimeout>>()

/** Cancels any pending deferred queue verification timer immediately on discard or backlog replacement. */
export function cancelDeferredQueueVerification(entry: QueueEntry): void {
  const timer = deferredQueueTimers.get(entry)
  if (timer !== undefined) {
    clearTimeout(timer)
    deferredQueueTimers.delete(entry)
  }
}

setTerminalOutputSyncCancelHook(cancelDeferredQueueVerification)

export function scheduleDeferredQueueVerification(entry: QueueEntry): void {
  if (deferredQueueTimers.has(entry) || queuedByTerminal.get(entry.terminal) !== entry) {
    return
  }
  let chunkOffset = 0
  let activeChunkRef: QueueEntry['chunks'][number] | null = null
  let state: SyncScanState = createSyncScanState()
  // Boundary phase continues across subsequent chunks in bounded slices when an uncertain chunk ends mid-escape.
  let boundaryPhase = false
  let boundaryIdx = 0
  let boundaryOffset = 0

  const stop = (): void => {
    cancelDeferredQueueVerification(entry)
    activeChunkRef = null
    boundaryPhase = false
  }

  const scheduleNext = (): void => {
    const timer = setTimeout(runSlice, 0)
    deferredQueueTimers.set(entry, timer)
  }

  const promoteChunkOpen = (target: QueueEntry['chunks'][number]): void => {
    if (target.syncOpen === 'open') {
      return
    }
    if (target.syncOpen === 'uncertain') {
      entry.queuedSyncUncertainChunks = Math.max(0, (entry.queuedSyncUncertainChunks ?? 1) - 1)
    }
    target.syncOpen = 'open'
    target.syncEnterState = undefined
    entry.queuedSyncOpenChunks = (entry.queuedSyncOpenChunks ?? 0) + 1
  }

  const runSlice = (): void => {
    deferredQueueTimers.delete(entry)
    if (
      queuedByTerminal.get(entry.terminal) !== entry ||
      entry.chunkIndex >= entry.chunks.length ||
      (entry.queuedSyncUncertainChunks ?? 0) <= 0
    ) {
      stop()
      return
    }
    let idx = entry.chunkIndex
    while (idx < entry.chunks.length && entry.chunks[idx].syncOpen !== 'uncertain') {
      idx += 1
    }
    if (idx >= entry.chunks.length) {
      entry.queuedSyncUncertainChunks = 0
      stop()
      return
    }
    const chunk = entry.chunks[idx]
    if (chunk !== activeChunkRef) {
      activeChunkRef = chunk
      chunkOffset = 0
      boundaryPhase = false
      state = chunk.syncEnterState
        ? cloneSyncScanState(chunk.syncEnterState)
        : createSyncScanState()
    }

    if (!boundaryPhase) {
      const end = Math.min(chunk.data.length, chunkOffset + DEFERRED_QUEUE_SLICE_CHARS)
      const slice =
        chunkOffset === 0 && end === chunk.data.length
          ? chunk.data
          : chunk.data.slice(chunkOffset, end)
      const res = scanStringForSyncOpen(slice, state)
      if (res === 'open') {
        promoteChunkOpen(chunk)
        stop()
        return
      }
      chunkOffset = end
      if (chunkOffset < chunk.data.length) {
        scheduleNext()
        return
      }
      if (state.parseState !== PARSE_GROUND) {
        boundaryPhase = true
        boundaryIdx = idx + 1
        boundaryOffset = 0
      }
    }

    if (boundaryPhase) {
      let remaining = DEFERRED_QUEUE_SLICE_CHARS
      while (
        boundaryIdx < entry.chunks.length &&
        state.parseState !== PARSE_GROUND &&
        remaining > 0
      ) {
        const nextChunk = entry.chunks[boundaryIdx]
        if (nextChunk.syncOpen === 'uncertain') {
          // Hand off our verified entering state to the next uncertain chunk; it will continue verification.
          nextChunk.syncEnterState = cloneSyncScanState(state)
          break
        }
        const budget = { remainingSteps: remaining }
        const boundary = advanceUntilGroundState(nextChunk.data, state, budget, boundaryOffset)
        const consumed = boundary.nextIndex - boundaryOffset
        remaining -= Math.max(1, consumed)
        if (boundary.result === 'open') {
          promoteChunkOpen(nextChunk)
          break
        }
        if (boundary.result === 'budget-exceeded') {
          boundaryOffset = boundary.nextIndex
          scheduleNext()
          return
        }
        if (boundary.nextIndex < nextChunk.data.length) {
          break
        }
        boundaryIdx += 1
        boundaryOffset = 0
      }
      if (
        boundaryIdx < entry.chunks.length &&
        state.parseState !== PARSE_GROUND &&
        entry.chunks[boundaryIdx].syncOpen !== 'uncertain' &&
        remaining <= 0
      ) {
        scheduleNext()
        return
      }
      if (boundaryIdx >= entry.chunks.length && state.parseState !== PARSE_GROUND) {
        // Publish verified tail state BEFORE clearing uncertainty so future enqueues inherit it.
        entry.syncTailState = cloneSyncScanState(state)
      }
    } else if (idx === entry.chunks.length - 1) {
      entry.syncTailState = cloneSyncScanState(state)
    }

    chunk.syncOpen = 'none'
    chunk.syncEnterState = undefined
    entry.queuedSyncUncertainChunks = Math.max(0, (entry.queuedSyncUncertainChunks ?? 1) - 1)
    activeChunkRef = null
    boundaryPhase = false
    if ((entry.queuedSyncUncertainChunks ?? 0) > 0) {
      scheduleNext()
    }
  }
  scheduleNext()
}
