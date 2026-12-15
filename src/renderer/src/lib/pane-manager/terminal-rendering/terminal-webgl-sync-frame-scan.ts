import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  queuedByTerminal,
  type QueueEntry
} from '../terminal-output/pane-terminal-output-queue-registry'
import { isTerminalWebglBackingReleased } from './terminal-webgl-hidden-canvas-release'
import {
  DEFAULT_SYNC_SCAN_STEP_BUDGET,
  MAX_SYNC_FALLBACK_UTF8_BYTES,
  PARSE_GROUND,
  advanceUntilGroundState,
  cloneSyncScanState,
  createSyncScanState,
  scanStringForSyncOpen,
  type SyncScanBudget,
  type SyncScanResult,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'
import {
  getObjectProp,
  readUtf8Interim,
  seedStateFromXtermParser
} from './terminal-webgl-sync-parser-seed'
import {
  ensureWriteParsedInvalidation,
  getWriteBufferGeneration,
  getWriteBufferScanCache,
  makeSyncSeedKey,
  scanWriteBufferItem,
  scheduleDeferredWriteBufferVerification,
  setWriteBufferScanCache
} from './terminal-webgl-sync-frame-cache'
import { scanPausedWriteBuffer } from './terminal-webgl-sync-paused-verify'
import { scheduleDeferredQueueVerification } from './terminal-webgl-sync-queue-verify'

export type SyncFramePredicate = (pane: ManagedPaneInternal) => boolean

function scanPendingWriteBuffer(
  terminal: object,
  core: object | null,
  state: SyncScanState,
  budget: SyncScanBudget
): SyncScanResult {
  const wb = getObjectProp(core, '_writeBuffer')
  if (!wb || !('_writeBuffer' in wb) || !Array.isArray(wb._writeBuffer)) {
    return 'none'
  }
  ensureWriteParsedInvalidation(terminal, wb)
  const writeList = wb._writeBuffer
  const offset =
    '_bufferOffset' in wb && typeof wb._bufferOffset === 'number' && wb._bufferOffset > 0
      ? wb._bufferOffset
      : 0
  if (offset >= writeList.length) {
    return 'none'
  }

  const awaitingAsync = '_isAwaitingAsyncHandler' in wb && wb._isAwaitingAsyncHandler === true
  const initialUtf8Interim = readUtf8Interim(core)
  const seedKey = makeSyncSeedKey(state, initialUtf8Interim)

  if (awaitingAsync) {
    const paused = scanPausedWriteBuffer(
      core,
      wb,
      writeList,
      offset,
      state,
      initialUtf8Interim,
      seedKey,
      budget
    )
    if (paused.handled) {
      return paused.result
    }
  }

  const generation = getWriteBufferGeneration(wb)
  const initialState = cloneSyncScanState(state)
  let utf8Interim = [...initialUtf8Interim]
  let startIdx = offset

  const cached = getWriteBufferScanCache(writeList)
  if (
    cached &&
    cached.generation === generation &&
    cached.fromOffset === offset &&
    cached.seedKey === seedKey &&
    cached.scannedEnd <= writeList.length &&
    cached.firstItem === writeList[offset] &&
    (cached.scannedEnd === offset || cached.lastItem === writeList[cached.scannedEnd - 1])
  ) {
    if (cached.result === 'open') {
      return 'open'
    }
    if (cached.result === 'uncertain') {
      return 'budget-exceeded'
    }
    Object.assign(state, cached.tailState)
    utf8Interim = [...cached.tailUtf8Interim]
    if (cached.scannedEnd === writeList.length) {
      return 'none'
    }
    startIdx = cached.scannedEnd
  }

  const getUtf8Interim = (): number[] => utf8Interim
  for (let i = startIdx; i < writeList.length; i++) {
    const itemRes = scanWriteBufferItem(writeList[i], state, budget, getUtf8Interim)
    if (itemRes === 'open') {
      setWriteBufferScanCache(writeList, {
        generation,
        fromOffset: offset,
        scannedEnd: i + 1,
        firstItem: writeList[offset],
        lastItem: writeList[i],
        seedKey,
        result: 'open',
        tailState: cloneSyncScanState(state),
        tailUtf8Interim: [...utf8Interim],
        verifyScheduled: false
      })
      return 'open'
    }
    if (itemRes === 'budget-exceeded') {
      scheduleDeferredWriteBufferVerification(
        wb,
        writeList,
        offset,
        initialState,
        seedKey,
        initialUtf8Interim
      )
      return 'budget-exceeded'
    }
  }
  setWriteBufferScanCache(writeList, {
    generation,
    fromOffset: offset,
    scannedEnd: writeList.length,
    firstItem: writeList[offset],
    lastItem: writeList.at(-1),
    seedKey,
    result: 'none',
    tailState: cloneSyncScanState(state),
    tailUtf8Interim: [...utf8Interim],
    verifyScheduled: false
  })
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
  const budget: SyncScanBudget = {
    remainingSteps: DEFAULT_SYNC_SCAN_STEP_BUDGET,
    remainingUtf8Bytes: MAX_SYNC_FALLBACK_UTF8_BYTES
  }

  if (hasWriteBuffer && scanPendingWriteBuffer(pane.terminal, core, state, budget) !== 'none') {
    return true
  }
  if (queued && hasQueued && scanQueuedBacklog(queued, state, budget) !== 'none') {
    return true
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
