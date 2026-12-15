import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  queuedByTerminal,
  type QueueEntry
} from '../terminal-output/pane-terminal-output-queue-registry'
import { isTerminalWebglBackingReleased } from './terminal-webgl-hidden-canvas-release'
import {
  DEFAULT_SYNC_SCAN_STEP_BUDGET,
  PARSE_GROUND,
  XTERM_LARGE_WRITE_CHARS,
  advanceUntilGroundState,
  cloneSyncScanState,
  createSyncScanState,
  scanCodepointsForSyncOpen,
  scanStringForSyncOpen,
  type SyncScanBudget,
  type SyncScanResult,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'
import {
  getNumProp,
  getObjectProp,
  readUtf8Interim,
  seedStateFromXtermParser
} from './terminal-webgl-sync-parser-seed'
import {
  getWriteBufferScanCache,
  makeSyncSeedKey,
  scanWriteBufferItem,
  scheduleDeferredQueueVerification,
  scheduleDeferredWriteBufferVerification,
  setWriteBufferScanCache
} from './terminal-webgl-sync-frame-cache'

export type SyncFramePredicate = (pane: ManagedPaneInternal) => boolean

function scanPendingWriteBuffer(
  core: object | null,
  state: SyncScanState,
  budget: SyncScanBudget
): SyncScanResult {
  const wb = getObjectProp(core, '_writeBuffer')
  if (!wb || !('_writeBuffer' in wb) || !Array.isArray(wb._writeBuffer)) {
    return 'none'
  }
  const writeList = wb._writeBuffer
  const offset =
    '_bufferOffset' in wb && typeof wb._bufferOffset === 'number' && wb._bufferOffset > 0
      ? wb._bufferOffset
      : 0
  if (offset >= writeList.length) {
    return 'none'
  }

  const awaitingAsync = '_isAwaitingAsyncHandler' in wb && wb._isAwaitingAsyncHandler === true
  const seedKey = makeSyncSeedKey(state)
  const initialState = cloneSyncScanState(state)
  let startIdx = offset

  if (!awaitingAsync) {
    const cached = getWriteBufferScanCache(wb)
    if (
      cached &&
      cached.writeList === writeList &&
      cached.fromOffset === offset &&
      cached.seedKey === seedKey
    ) {
      if (cached.result === 'open' && cached.scannedEnd <= writeList.length) {
        return 'open'
      }
      if (cached.result === 'uncertain') {
        return 'budget-exceeded'
      }
      if (cached.result === 'none' && cached.scannedEnd <= writeList.length) {
        Object.assign(state, cached.tailState)
        if (cached.scannedEnd === writeList.length) {
          return 'none'
        }
        startIdx = cached.scannedEnd
      }
    }
  }

  let utf8Interim: number[] | null = null
  const getUtf8Interim = (): number[] => (utf8Interim ??= readUtf8Interim(core))

  // If paused mid-write in an async handler, scan only the unparsed _parseBuffer suffix + remaining large-write blocks.
  if (awaitingAsync) {
    const inputHandler = getObjectProp(core, '_inputHandler')
    const ihStack = getObjectProp(inputHandler, '_parseStack')
    const pStack = getObjectProp(getObjectProp(inputHandler, '_parser'), '_parseStack')
    const parseBuffer =
      inputHandler &&
      '_parseBuffer' in inputHandler &&
      inputHandler._parseBuffer instanceof Uint32Array
        ? inputHandler._parseBuffer
        : null
    const chunkPos = getNumProp(pStack, 'chunkPos')
    const decodedLength = getNumProp(ihStack, 'decodedLength')
    if (
      ihStack &&
      'paused' in ihStack &&
      ihStack.paused === true &&
      chunkPos !== null &&
      decodedLength !== null &&
      parseBuffer
    ) {
      const bufRes = scanCodepointsForSyncOpen(
        parseBuffer,
        Math.max(0, chunkPos + 1),
        Math.min(decodedLength, parseBuffer.length),
        state,
        budget
      )
      if (bufRes !== 'none') {
        return bufRes
      }
      // xterm stores the start of the current 131,072-unit block in _parseStack.position; the undecoded tail starts one block later.
      const currentWrite = writeList[offset]
      const nextBlockStart = (getNumProp(ihStack, 'position') ?? 0) + XTERM_LARGE_WRITE_CHARS
      const tail =
        typeof currentWrite === 'string' && currentWrite.length > XTERM_LARGE_WRITE_CHARS
          ? nextBlockStart < currentWrite.length
            ? currentWrite.slice(nextBlockStart)
            : null
          : currentWrite instanceof Uint8Array && currentWrite.length > XTERM_LARGE_WRITE_CHARS
            ? nextBlockStart < currentWrite.length
              ? currentWrite.subarray(nextBlockStart)
              : null
            : null
      if (tail !== null) {
        const tailRes = scanWriteBufferItem(tail, state, budget, getUtf8Interim)
        if (tailRes !== 'none') {
          return tailRes
        }
      }
      startIdx = offset + 1
    }
  }

  for (let i = startIdx; i < writeList.length; i++) {
    const itemRes = scanWriteBufferItem(writeList[i], state, budget, getUtf8Interim)
    if (itemRes === 'open') {
      if (!awaitingAsync) {
        setWriteBufferScanCache(wb, {
          writeList,
          fromOffset: offset,
          scannedEnd: i + 1,
          seedKey,
          result: 'open',
          tailState: cloneSyncScanState(state),
          verifyScheduled: false
        })
      }
      return 'open'
    }
    if (itemRes === 'budget-exceeded') {
      if (!awaitingAsync) {
        scheduleDeferredWriteBufferVerification(
          wb,
          writeList,
          offset,
          initialState,
          seedKey,
          readUtf8Interim(core)
        )
      }
      return 'budget-exceeded'
    }
  }
  if (!awaitingAsync) {
    setWriteBufferScanCache(wb, {
      writeList,
      fromOffset: offset,
      scannedEnd: writeList.length,
      seedKey,
      result: 'none',
      tailState: cloneSyncScanState(state),
      verifyScheduled: false
    })
  }
  return 'none'
}

function scanQueuedBacklog(
  queued: QueueEntry,
  state: SyncScanState,
  budget: SyncScanBudget
): SyncScanResult {
  if ((queued.queuedSyncOpenChunks ?? 0) > 0) {
    return 'open'
  }
  let idx = queued.chunkIndex
  let resumeOffset = 0
  if (state.parseState !== PARSE_GROUND) {
    while (idx < queued.chunks.length && state.parseState !== PARSE_GROUND) {
      const boundary = advanceUntilGroundState(queued.chunks[idx].data, state, budget)
      if (boundary.result !== 'none') {
        return boundary.result
      }
      if (boundary.nextIndex < queued.chunks[idx].data.length) {
        resumeOffset = boundary.nextIndex
        break
      }
      idx += 1
    }
  }
  if ((queued.queuedSyncUncertainChunks ?? 0) > 0) {
    scheduleDeferredQueueVerification(queued)
    return 'budget-exceeded'
  }
  // If chunks carry incremental metadata from enqueueChunk, zero open/uncertain chunks guarantees no DEC-2026 open in O(1).
  if (idx < queued.chunks.length && queued.chunks[idx].syncOpen !== undefined) {
    return 'none'
  }
  for (let i = idx; i < queued.chunks.length; i++) {
    const res = scanStringForSyncOpen(
      queued.chunks[i].data,
      state,
      budget,
      i === idx ? resumeOffset : 0
    )
    if (res !== 'none') {
      return res
    }
  }
  return 'none'
}

/** True when a live (uncollapsed) WebGL pane is latched in, has a queued DEC-2026 frame, or awaits deferred backlog verification. */
export function isPaneHoldingSynchronizedFrame(pane: ManagedPaneInternal): boolean {
  if (!pane.webglAddon || isTerminalWebglBackingReleased(pane.terminal)) {
    return false
  }
  if (pane.terminal?.modes?.synchronizedOutputMode) {
    return true
  }
  const queued = queuedByTerminal.get(pane.terminal)
  const hasQueued = Boolean(queued && queued.chunkIndex < queued.chunks.length)
  if (hasQueued && queued && (queued.queuedSyncOpenChunks ?? 0) > 0) {
    return true
  }
  const core = getObjectProp(pane.terminal, '_core')
  const wb = getObjectProp(core, '_writeBuffer')
  const wbOffset =
    wb && '_bufferOffset' in wb && typeof wb._bufferOffset === 'number'
      ? Math.max(0, wb._bufferOffset)
      : 0
  const hasWriteBuffer = Boolean(
    wb &&
    '_writeBuffer' in wb &&
    Array.isArray(wb._writeBuffer) &&
    wbOffset < wb._writeBuffer.length
  )
  if (!hasWriteBuffer && !hasQueued) {
    return false
  }

  const state = createSyncScanState()
  seedStateFromXtermParser(core, state)
  const budget: SyncScanBudget = { remainingSteps: DEFAULT_SYNC_SCAN_STEP_BUDGET }

  if (hasWriteBuffer) {
    const wbRes = scanPendingWriteBuffer(core, state, budget)
    if (wbRes !== 'none') {
      return true
    }
  }
  if (queued && hasQueued) {
    const queuedRes = scanQueuedBacklog(queued, state, budget)
    if (queuedRes !== 'none') {
      return true
    }
  }
  return false
}

/** Memoize per-pane DEC-2026 backlog scans across one suspension transaction. */
export function createSyncFramePredicate(): SyncFramePredicate {
  const cache = new Map<ManagedPaneInternal, boolean>()
  return (pane) => {
    const cached = cache.get(pane)
    if (cached !== undefined) {
      return cached
    }
    const result = isPaneHoldingSynchronizedFrame(pane)
    cache.set(pane, result)
    return result
  }
}
