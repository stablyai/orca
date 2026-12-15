import {
  PARSE_GROUND,
  cloneSyncScanState,
  decodeXtermUtf8Bytes,
  scanStringForSyncOpen,
  type SyncScanBudget,
  type SyncScanResult,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'

const DEFERRED_VERIFY_SLICE_CHARS = 16_384

export type WriteBufferScanCache = {
  generation: number
  fromOffset: number
  scannedEnd: number
  firstItem: unknown
  lastItem: unknown
  seedKey: string
  result: 'open' | 'none' | 'uncertain'
  tailState: SyncScanState
  tailUtf8Interim: number[]
  verifyScheduled: boolean
}

type WriteBufferMeta = {
  generation: number
  cancelDeferred: (() => void) | null
}

// Weakly keyed by backing array so xterm slice compaction immediately lets old arrays and caches GC.
const writeBufferCaches = new WeakMap<unknown[], WriteBufferScanCache>()
const writeBufferMeta = new WeakMap<object, WriteBufferMeta>()
const writeParsedWatched = new WeakSet<object>()

export function getWriteBufferGeneration(wb: object): number {
  return writeBufferMeta.get(wb)?.generation ?? 0
}

function getOrCreateMeta(wb: object): WriteBufferMeta {
  let meta = writeBufferMeta.get(wb)
  if (!meta) {
    meta = { generation: 0, cancelDeferred: null }
    writeBufferMeta.set(wb, meta)
  }
  return meta
}

export function registerWriteBufferDeferredCancel(wb: object, cancel: () => void): void {
  const meta = getOrCreateMeta(wb)
  meta.cancelDeferred?.()
  meta.cancelDeferred = cancel
}

export function clearWriteBufferDeferredCancel(wb: object, cancel: () => void): void {
  const meta = writeBufferMeta.get(wb)
  if (meta && meta.cancelDeferred === cancel) {
    meta.cancelDeferred = null
  }
}

function invalidateWriteBufferMeta(wb: object): void {
  const meta = getOrCreateMeta(wb)
  meta.generation += 1
  meta.cancelDeferred?.()
  meta.cancelDeferred = null
}

/** Invalidates cached writeBuffer scans whenever xterm finishes parsing a write cycle. */
export function ensureWriteParsedInvalidation(terminal: object, wb: object): void {
  if (writeParsedWatched.has(terminal)) {
    return
  }
  writeParsedWatched.add(terminal)
  if ('onWriteParsed' in terminal && typeof terminal.onWriteParsed === 'function') {
    terminal.onWriteParsed(() => {
      invalidateWriteBufferMeta(wb)
    })
  }
}

export function makeSyncSeedKey(state: SyncScanState, utf8Interim: readonly number[]): string {
  const utf8Part = utf8Interim.length === 0 ? '' : `|u:${utf8Interim.join(',')}`
  if (state.parseState === PARSE_GROUND) {
    return `G${utf8Part}`
  }
  return `${state.parseState}:${state.curParam}:${state.paramCount}:${state.inSubparam ? 1 : 0}:${state.rejectDigits ? 1 : 0}:${state.saw2026 ? 1 : 0}${utf8Part}`
}

export function getWriteBufferScanCache(writeList: unknown[]): WriteBufferScanCache | undefined {
  return writeBufferCaches.get(writeList)
}

export function setWriteBufferScanCache(writeList: unknown[], cache: WriteBufferScanCache): void {
  writeBufferCaches.set(writeList, cache)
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
    if (budget?.remainingUtf8Bytes !== undefined) {
      if (item.length > budget.remainingUtf8Bytes) {
        return 'budget-exceeded'
      }
      budget.remainingUtf8Bytes -= item.length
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
  const meta = getOrCreateMeta(wb)
  const existing = writeBufferCaches.get(writeList)
  if (
    existing &&
    existing.generation === meta.generation &&
    existing.fromOffset === offset &&
    existing.seedKey === seedKey &&
    existing.verifyScheduled
  ) {
    return
  }
  meta.cancelDeferred?.()
  const gen = meta.generation
  const cache: WriteBufferScanCache = {
    generation: gen,
    fromOffset: offset,
    scannedEnd: offset,
    firstItem: writeList[offset],
    lastItem: undefined,
    seedKey,
    result: 'uncertain',
    tailState: cloneSyncScanState(seedState),
    tailUtf8Interim: [...initialUtf8Interim],
    verifyScheduled: true
  }
  writeBufferCaches.set(writeList, cache)
  const listRef = new WeakRef(writeList)
  let itemIdx = offset
  let charOffset = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const state = cloneSyncScanState(seedState)
  const utf8Interim = [...initialUtf8Interim]

  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    cache.verifyScheduled = false
    if (meta.cancelDeferred === cancel) {
      meta.cancelDeferred = null
    }
  }
  meta.cancelDeferred = cancel

  const runSlice = (): void => {
    timer = null
    const list = listRef.deref()
    const currentList =
      '_writeBuffer' in wb && Array.isArray(wb._writeBuffer) ? wb._writeBuffer : null
    const currentOffset =
      '_bufferOffset' in wb && typeof wb._bufferOffset === 'number' && wb._bufferOffset > 0
        ? wb._bufferOffset
        : 0
    if (
      !list ||
      meta.generation !== gen ||
      writeBufferCaches.get(list) !== cache ||
      currentList !== list ||
      currentOffset !== offset ||
      list[offset] !== cache.firstItem
    ) {
      cancel()
      return
    }
    let processedChars = 0
    while (itemIdx < list.length && processedChars < DEFERRED_VERIFY_SLICE_CHARS) {
      const item = list[itemIdx]
      const remainingChars = DEFERRED_VERIFY_SLICE_CHARS - processedChars
      if (typeof item === 'string') {
        const sliceEnd = Math.min(item.length, charOffset + remainingChars)
        const slice =
          charOffset === 0 && sliceEnd === item.length ? item : item.slice(charOffset, sliceEnd)
        if (scanStringForSyncOpen(slice, state) === 'open') {
          cache.result = 'open'
          cache.scannedEnd = itemIdx + 1
          cache.lastItem = item
          cache.tailState = cloneSyncScanState(state)
          cache.tailUtf8Interim = [...utf8Interim]
          cancel()
          return
        }
        processedChars += sliceEnd - charOffset
        charOffset = sliceEnd
        if (charOffset < item.length) {
          timer = setTimeout(runSlice, 0)
          return
        }
      } else if (item instanceof Uint8Array) {
        const sliceEnd = Math.min(item.length, charOffset + remainingChars)
        const decoded = decodeXtermUtf8Bytes(item.subarray(charOffset, sliceEnd), utf8Interim)
        if (scanStringForSyncOpen(decoded, state) === 'open') {
          cache.result = 'open'
          cache.scannedEnd = itemIdx + 1
          cache.lastItem = item
          cache.tailState = cloneSyncScanState(state)
          cache.tailUtf8Interim = [...utf8Interim]
          cancel()
          return
        }
        processedChars += sliceEnd - charOffset
        charOffset = sliceEnd
        if (charOffset < item.length) {
          timer = setTimeout(runSlice, 0)
          return
        }
      }
      cache.lastItem = item
      itemIdx += 1
      charOffset = 0
      cache.scannedEnd = itemIdx
      cache.tailState = cloneSyncScanState(state)
      cache.tailUtf8Interim = [...utf8Interim]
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
