import {
  XTERM_LARGE_WRITE_CHARS,
  cloneSyncScanState,
  decodeXtermUtf8Bytes,
  scanCodepointsForSyncOpen,
  scanStringForSyncOpen,
  type SyncScanBudget,
  type SyncScanResult,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'
import { getNumProp, getObjectProp } from './terminal-webgl-sync-parser-seed'
import {
  clearWriteBufferDeferredCancel,
  getWriteBufferGeneration,
  registerWriteBufferDeferredCancel,
  scanWriteBufferItem
} from './terminal-webgl-sync-frame-cache'

const DEFERRED_PAUSED_SLICE_CHARS = 16_384

export type PausedWriteScanCache = {
  generation: number
  snapshotKey: string
  result: 'open' | 'none' | 'uncertain'
  verifyScheduled: boolean
}

const pausedWriteCaches = new WeakMap<unknown[], PausedWriteScanCache>()

export function getPausedWriteScanCache(writeList: unknown[]): PausedWriteScanCache | undefined {
  return pausedWriteCaches.get(writeList)
}

export function setPausedWriteScanCache(writeList: unknown[], cache: PausedWriteScanCache): void {
  pausedWriteCaches.set(writeList, cache)
}

export function scheduleDeferredPausedWriteVerification(args: {
  writeList: unknown[]
  offset: number
  parseBuffer: Uint32Array
  chunkPos: number
  decodedLength: number
  position: number
  seedState: SyncScanState
  snapshotKey: string
  initialUtf8Interim: number[]
  generation: number
  getCurrentGeneration: () => number
  registerCancel: (cancel: () => void) => void
  clearCancel: (cancel: () => void) => void
  isStillPausedAtSnapshot: () => boolean
}): void {
  const { writeList, offset, parseBuffer, chunkPos, decodedLength, position, snapshotKey } = args
  const existing = pausedWriteCaches.get(writeList)
  if (
    existing &&
    existing.generation === args.generation &&
    existing.snapshotKey === snapshotKey &&
    existing.verifyScheduled
  ) {
    return
  }
  const cache: PausedWriteScanCache = {
    generation: args.generation,
    snapshotKey,
    result: 'uncertain',
    verifyScheduled: true
  }
  pausedWriteCaches.set(writeList, cache)
  const listRef = new WeakRef(writeList)
  const state = cloneSyncScanState(args.seedState)
  const utf8Interim = [...args.initialUtf8Interim]
  let phase: 'buffer' | 'tail' | 'rest' = 'buffer'
  let bufIdx = Math.max(0, chunkPos + 1)
  const bufEnd = Math.min(decodedLength, parseBuffer.length)
  let tailOffset = position + XTERM_LARGE_WRITE_CHARS
  let itemIdx = offset + 1
  let itemOffset = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    cache.verifyScheduled = false
    args.clearCancel(cancel)
  }
  args.registerCancel(cancel)

  const runSlice = (): void => {
    timer = null
    const list = listRef.deref()
    if (
      !list ||
      args.getCurrentGeneration() !== args.generation ||
      pausedWriteCaches.get(list) !== cache ||
      !args.isStillPausedAtSnapshot()
    ) {
      cancel()
      return
    }
    let remaining = DEFERRED_PAUSED_SLICE_CHARS
    if (phase === 'buffer') {
      const sliceEnd = Math.min(bufEnd, bufIdx + remaining)
      if (scanCodepointsForSyncOpen(parseBuffer, bufIdx, sliceEnd, state) === 'open') {
        cache.result = 'open'
        cancel()
        return
      }
      remaining -= sliceEnd - bufIdx
      bufIdx = sliceEnd
      if (bufIdx < bufEnd) {
        timer = setTimeout(runSlice, 0)
        return
      }
      phase = 'tail'
    }
    if (phase === 'tail') {
      const current = list[offset]
      if (
        (typeof current === 'string' || current instanceof Uint8Array) &&
        current.length > XTERM_LARGE_WRITE_CHARS &&
        tailOffset < current.length
      ) {
        const sliceEnd = Math.min(current.length, tailOffset + Math.max(1, remaining))
        const decoded =
          typeof current === 'string'
            ? current.slice(tailOffset, sliceEnd)
            : decodeXtermUtf8Bytes(current.subarray(tailOffset, sliceEnd), utf8Interim)
        if (scanStringForSyncOpen(decoded, state) === 'open') {
          cache.result = 'open'
          cancel()
          return
        }
        remaining -= sliceEnd - tailOffset
        tailOffset = sliceEnd
        if (tailOffset < current.length) {
          timer = setTimeout(runSlice, 0)
          return
        }
      }
      phase = 'rest'
    }
    while (itemIdx < list.length && remaining > 0) {
      const item = list[itemIdx]
      if (typeof item === 'string' || item instanceof Uint8Array) {
        const sliceEnd = Math.min(item.length, itemOffset + remaining)
        const decoded =
          typeof item === 'string'
            ? item.slice(itemOffset, sliceEnd)
            : decodeXtermUtf8Bytes(item.subarray(itemOffset, sliceEnd), utf8Interim)
        if (scanStringForSyncOpen(decoded, state) === 'open') {
          cache.result = 'open'
          cancel()
          return
        }
        remaining -= sliceEnd - itemOffset
        itemOffset = sliceEnd
        if (itemOffset < item.length) {
          timer = setTimeout(runSlice, 0)
          return
        }
      }
      itemIdx += 1
      itemOffset = 0
    }
    if (itemIdx < list.length) {
      timer = setTimeout(runSlice, 0)
      return
    }
    cache.result = 'none'
    cancel()
  }
  timer = setTimeout(runSlice, 0)
}

export function scanPausedWriteBuffer(
  core: object | null,
  wb: object,
  writeList: unknown[],
  offset: number,
  state: SyncScanState,
  initialUtf8Interim: number[],
  seedKey: string,
  budget: SyncScanBudget
): { handled: boolean; result: SyncScanResult } {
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
    !ihStack ||
    !('paused' in ihStack) ||
    ihStack.paused !== true ||
    chunkPos === null ||
    decodedLength === null ||
    !parseBuffer
  ) {
    return { handled: false, result: 'none' }
  }

  const position = getNumProp(ihStack, 'position') ?? 0
  const generation = getWriteBufferGeneration(wb)
  const snapshotKey = `${offset}:${writeList.length}:${chunkPos}:${decodedLength}:${position}:${seedKey}`
  const cachedPaused = getPausedWriteScanCache(writeList)
  if (
    cachedPaused &&
    cachedPaused.generation === generation &&
    cachedPaused.snapshotKey === snapshotKey
  ) {
    return {
      handled: true,
      result: cachedPaused.result === 'uncertain' ? 'budget-exceeded' : cachedPaused.result
    }
  }

  const initialState = cloneSyncScanState(state)
  const utf8Interim = [...initialUtf8Interim]
  const getUtf8 = (): number[] => utf8Interim
  const cacheAndReturn = (result: 'open' | 'none'): { handled: true; result: 'open' | 'none' } => {
    setPausedWriteScanCache(writeList, {
      generation,
      snapshotKey,
      result,
      verifyScheduled: false
    })
    return { handled: true, result }
  }
  const defer = (): { handled: true; result: 'budget-exceeded' } => {
    scheduleDeferredPausedWriteVerification({
      writeList,
      offset,
      parseBuffer,
      chunkPos,
      decodedLength,
      position,
      seedState: initialState,
      snapshotKey,
      initialUtf8Interim,
      generation,
      getCurrentGeneration: () => getWriteBufferGeneration(wb),
      registerCancel: (cancel) => registerWriteBufferDeferredCancel(wb, cancel),
      clearCancel: (cancel) => clearWriteBufferDeferredCancel(wb, cancel),
      isStillPausedAtSnapshot: () =>
        '_isAwaitingAsyncHandler' in wb &&
        wb._isAwaitingAsyncHandler === true &&
        'paused' in ihStack &&
        ihStack.paused === true &&
        getNumProp(pStack, 'chunkPos') === chunkPos &&
        (getNumProp(ihStack, 'position') ?? 0) === position &&
        '_writeBuffer' in wb &&
        wb._writeBuffer === writeList &&
        (getNumProp(wb, '_bufferOffset') ?? 0) === offset
    })
    return { handled: true, result: 'budget-exceeded' }
  }

  const bufRes = scanCodepointsForSyncOpen(
    parseBuffer,
    Math.max(0, chunkPos + 1),
    Math.min(decodedLength, parseBuffer.length),
    state,
    budget
  )
  if (bufRes === 'open') {
    return cacheAndReturn('open')
  }
  if (bufRes === 'budget-exceeded') {
    return defer()
  }

  const currentWrite = writeList[offset]
  const nextBlockStart = position + XTERM_LARGE_WRITE_CHARS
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
    const tailRes = scanWriteBufferItem(tail, state, budget, getUtf8)
    if (tailRes === 'open') {
      return cacheAndReturn('open')
    }
    if (tailRes === 'budget-exceeded') {
      return defer()
    }
  }
  for (let i = offset + 1; i < writeList.length; i++) {
    const res = scanWriteBufferItem(writeList[i], state, budget, getUtf8)
    if (res === 'open') {
      return cacheAndReturn('open')
    }
    if (res === 'budget-exceeded') {
      return defer()
    }
  }
  return cacheAndReturn('none')
}
