import type { QueueEntry } from '../terminal-output/pane-terminal-output-queue-registry'
import {
  DEFAULT_SYNC_SCAN_STEP_BUDGET,
  MAX_SYNC_FALLBACK_UTF8_BYTES,
  PARSE_GROUND,
  advanceUntilGroundState,
  cloneSyncScanState,
  createSyncScanState,
  decodeXtermUtf8Bytes,
  scanStringForSyncOpen,
  type SyncScanBudget,
  type SyncScanResult,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'

const DEFERRED_VERIFY_SLICE_CHARS = 16_384

export type WriteBufferScanCache = {
  writeList: unknown[]
  fromOffset: number
  scannedEnd: number
  seedKey: string
  result: 'open' | 'none' | 'uncertain'
  tailState: SyncScanState
  verifyScheduled: boolean
}

const writeBufferCaches = new WeakMap<object, WriteBufferScanCache>()
const deferredQueueVerifiers = new WeakSet<QueueEntry>()

export function makeSyncSeedKey(state: SyncScanState): string {
  if (state.parseState === PARSE_GROUND) {
    return 'G'
  }
  return `${state.parseState}:${state.curParam}:${state.paramCount}:${state.inSubparam ? 1 : 0}:${state.rejectDigits ? 1 : 0}:${state.saw2026 ? 1 : 0}`
}

export function getWriteBufferScanCache(wb: object): WriteBufferScanCache | undefined {
  return writeBufferCaches.get(wb)
}

export function setWriteBufferScanCache(wb: object, cache: WriteBufferScanCache): void {
  writeBufferCaches.set(wb, cache)
}

export function scanWriteBufferItem(
  item: unknown,
  state: SyncScanState,
  budget: SyncScanBudget | undefined,
  getUtf8Interim: () => number[],
  startOffset = 0
): SyncScanResult {
  if (typeof item === 'string') {
    return item.length > startOffset
      ? scanStringForSyncOpen(item, state, budget, startOffset)
      : 'none'
  }
  if (item instanceof Uint8Array) {
    if (budget && item.length > MAX_SYNC_FALLBACK_UTF8_BYTES) {
      return 'budget-exceeded'
    }
    const decoded = decodeXtermUtf8Bytes(item, getUtf8Interim())
    return decoded.length > startOffset
      ? scanStringForSyncOpen(decoded, state, budget, startOffset)
      : 'none'
  }
  return 'none'
}

export function scheduleDeferredWriteBufferVerification(
  wb: object,
  writeList: unknown[],
  offset: number,
  seedState: SyncScanState,
  seedKey: string,
  initialUtf8Interim: number[]
): void {
  const existing = writeBufferCaches.get(wb)
  if (
    existing &&
    existing.writeList === writeList &&
    existing.fromOffset === offset &&
    existing.seedKey === seedKey &&
    existing.verifyScheduled
  ) {
    return
  }
  const cache: WriteBufferScanCache = {
    writeList,
    fromOffset: offset,
    scannedEnd: offset,
    seedKey,
    result: 'uncertain',
    tailState: cloneSyncScanState(seedState),
    verifyScheduled: true
  }
  writeBufferCaches.set(wb, cache)
  let itemIdx = offset
  let charOffset = 0
  const state = cloneSyncScanState(seedState)
  const utf8Interim = [...initialUtf8Interim]

  const runSlice = (): void => {
    const currentList =
      '_writeBuffer' in wb && Array.isArray(wb._writeBuffer) ? wb._writeBuffer : null
    const currentOffset =
      '_bufferOffset' in wb && typeof wb._bufferOffset === 'number' && wb._bufferOffset > 0
        ? wb._bufferOffset
        : 0
    if (
      writeBufferCaches.get(wb) !== cache ||
      currentList !== writeList ||
      currentOffset !== offset
    ) {
      cache.verifyScheduled = false
      return
    }
    let processedChars = 0
    while (itemIdx < writeList.length && processedChars < DEFERRED_VERIFY_SLICE_CHARS) {
      const item = writeList[itemIdx]
      const remainingChars = DEFERRED_VERIFY_SLICE_CHARS - processedChars
      if (typeof item === 'string') {
        const sliceEnd = Math.min(item.length, charOffset + remainingChars)
        const slice =
          charOffset === 0 && sliceEnd === item.length ? item : item.slice(charOffset, sliceEnd)
        const res = scanStringForSyncOpen(slice, state)
        if (res === 'open') {
          cache.result = 'open'
          cache.scannedEnd = itemIdx + 1
          cache.tailState = cloneSyncScanState(state)
          cache.verifyScheduled = false
          return
        }
        processedChars += sliceEnd - charOffset
        charOffset = sliceEnd
        if (charOffset < item.length) {
          setTimeout(runSlice, 0)
          return
        }
      } else if (item instanceof Uint8Array) {
        const sliceEnd = Math.min(item.length, charOffset + remainingChars)
        const decoded = decodeXtermUtf8Bytes(item.subarray(charOffset, sliceEnd), utf8Interim)
        const res = scanStringForSyncOpen(decoded, state)
        if (res === 'open') {
          cache.result = 'open'
          cache.scannedEnd = itemIdx + 1
          cache.tailState = cloneSyncScanState(state)
          cache.verifyScheduled = false
          return
        }
        processedChars += sliceEnd - charOffset
        charOffset = sliceEnd
        if (charOffset < item.length) {
          setTimeout(runSlice, 0)
          return
        }
      }
      itemIdx += 1
      charOffset = 0
      cache.scannedEnd = itemIdx
      cache.tailState = cloneSyncScanState(state)
    }
    if (itemIdx < writeList.length) {
      setTimeout(runSlice, 0)
      return
    }
    cache.result = 'none'
    cache.verifyScheduled = false
  }
  setTimeout(runSlice, 0)
}

export function scheduleDeferredQueueVerification(entry: QueueEntry): void {
  if (deferredQueueVerifiers.has(entry)) {
    return
  }
  deferredQueueVerifiers.add(entry)
  let chunkOffset = 0
  let activeChunkRef: QueueEntry['chunks'][number] | null = null
  let state = createSyncScanState()

  const runSlice = (): void => {
    if (entry.chunkIndex >= entry.chunks.length || (entry.queuedSyncUncertainChunks ?? 0) <= 0) {
      deferredQueueVerifiers.delete(entry)
      return
    }
    let idx = entry.chunkIndex
    while (idx < entry.chunks.length && entry.chunks[idx].syncOpen !== 'uncertain') {
      idx += 1
    }
    if (idx >= entry.chunks.length) {
      entry.queuedSyncUncertainChunks = 0
      deferredQueueVerifiers.delete(entry)
      return
    }
    const chunk = entry.chunks[idx]
    if (chunk !== activeChunkRef) {
      activeChunkRef = chunk
      chunkOffset = 0
      state = createSyncScanState()
    }
    const end = Math.min(chunk.data.length, chunkOffset + DEFERRED_VERIFY_SLICE_CHARS)
    const slice =
      chunkOffset === 0 && end === chunk.data.length
        ? chunk.data
        : chunk.data.slice(chunkOffset, end)
    const res = scanStringForSyncOpen(slice, state)
    if (res === 'open') {
      chunk.syncOpen = 'open'
      entry.queuedSyncUncertainChunks = Math.max(0, (entry.queuedSyncUncertainChunks ?? 1) - 1)
      entry.queuedSyncOpenChunks = (entry.queuedSyncOpenChunks ?? 0) + 1
      activeChunkRef = null
      deferredQueueVerifiers.delete(entry)
      return
    }
    chunkOffset = end
    if (chunkOffset < chunk.data.length) {
      setTimeout(runSlice, 0)
      return
    }
    // If this uncertain chunk ended mid-escape, resolve the boundary across subsequent chunks before clearing uncertainty.
    if (state.parseState !== PARSE_GROUND) {
      const boundaryBudget: SyncScanBudget = { remainingSteps: DEFAULT_SYNC_SCAN_STEP_BUDGET }
      for (
        let nextIdx = idx + 1;
        nextIdx < entry.chunks.length && state.parseState !== PARSE_GROUND;
        nextIdx++
      ) {
        const nextChunk = entry.chunks[nextIdx]
        const boundary = advanceUntilGroundState(nextChunk.data, state, boundaryBudget)
        if (boundary.result === 'open') {
          if (nextChunk.syncOpen !== 'open') {
            if (nextChunk.syncOpen === 'uncertain') {
              entry.queuedSyncUncertainChunks = Math.max(
                0,
                (entry.queuedSyncUncertainChunks ?? 1) - 1
              )
            }
            nextChunk.syncOpen = 'open'
            entry.queuedSyncOpenChunks = (entry.queuedSyncOpenChunks ?? 0) + 1
          }
          break
        }
      }
    }
    chunk.syncOpen = 'none'
    entry.queuedSyncUncertainChunks = Math.max(0, (entry.queuedSyncUncertainChunks ?? 1) - 1)
    activeChunkRef = null
    if ((entry.queuedSyncUncertainChunks ?? 0) > 0) {
      setTimeout(runSlice, 0)
      return
    }
    deferredQueueVerifiers.delete(entry)
  }
  setTimeout(runSlice, 0)
}
