import type { ManagedPaneInternal } from '../pane-manager-types'
import { queuedByTerminal } from '../terminal-output/pane-terminal-output-queue-registry'
import { isTerminalWebglBackingReleased } from './terminal-webgl-hidden-canvas-release'
import {
  ASCII_QUESTION,
  DEC_SYNC_MODE,
  MAX_TRACKED_PARAM,
  PARSE_CSI_ENTRY,
  PARSE_ESC,
  PARSE_GROUND,
  PARSE_PRIV_CSI_PARAM,
  XTERM_LARGE_WRITE_CHARS,
  XTERM_MAX_PARAMS,
  codepointsContainSyncOpen,
  decodeXtermUtf8Bytes,
  stringContainsSyncOpen,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'

const XTERM_STATE_ESC = 1
const XTERM_STATE_CSI_ENTRY = 3
const XTERM_STATE_CSI_PARAM = 4

export type SyncFramePredicate = (pane: ManagedPaneInternal) => boolean

function getNumProp(obj: object | null, key: string): number | null {
  if (!obj || !(key in obj)) {
    return null
  }
  const value = Reflect.get(obj, key)
  return typeof value === 'number' ? value : null
}

function getObjectProp(obj: unknown, key: string): object | null {
  if (!obj || typeof obj !== 'object' || !(key in obj)) {
    return null
  }
  const value = Reflect.get(obj, key)
  return value && typeof value === 'object' ? value : null
}

function seedStateFromXtermParser(core: object | null, state: SyncScanState): void {
  const inputHandler = getObjectProp(core, '_inputHandler')
  const parser = getObjectProp(inputHandler, '_parser')
  if (!parser || !('currentState' in parser)) {
    return
  }
  const parseStack = getObjectProp(parser, '_parseStack')
  const parseBuffer =
    inputHandler &&
    '_parseBuffer' in inputHandler &&
    inputHandler._parseBuffer instanceof Uint32Array
      ? inputHandler._parseBuffer
      : null
  const stackState = getNumProp(parseStack, 'state')
  const chunkPos = getNumProp(parseStack, 'chunkPos')
  const transition = getNumProp(parseStack, 'transition')
  let currentState = parser.currentState
  if (stackState !== null && stackState !== 0) {
    // Async OSC/DCS/APC (states 5..7) terminated by 0x1b restore ESCAPE on resume before parsing chunkPos + 1.
    if (
      stackState >= 5 &&
      stackState <= 7 &&
      parseBuffer &&
      chunkPos !== null &&
      chunkPos >= 0 &&
      chunkPos < parseBuffer.length &&
      parseBuffer[chunkPos] === 0x1b
    ) {
      currentState = XTERM_STATE_ESC
    } else if (transition !== null) {
      currentState = transition & 0xff
    }
  }
  if (currentState === XTERM_STATE_ESC) {
    state.parseState = PARSE_ESC
    return
  }
  if (currentState === XTERM_STATE_CSI_ENTRY) {
    state.parseState = PARSE_CSI_ENTRY
    return
  }
  if (
    currentState !== XTERM_STATE_CSI_PARAM ||
    !('_collect' in parser) ||
    parser._collect !== ASCII_QUESTION
  ) {
    return
  }
  state.parseState = PARSE_PRIV_CSI_PARAM
  const p = getObjectProp(parser, '_params')
  const rawLength = getNumProp(p, 'length') ?? 0
  const params = getObjectProp(p, 'params')
  const paramArr = Array.isArray(params) || params instanceof Int32Array ? params : null
  if (!p || !paramArr || rawLength <= 0) {
    return
  }
  const count = Math.min(rawLength, XTERM_MAX_PARAMS)
  for (let i = 0; i < count - 1; i++) {
    if (paramArr[i] === DEC_SYNC_MODE) {
      state.saw2026 = true
    }
  }
  const lastVal = paramArr[count - 1]
  state.paramCount = count
  state.curParam =
    typeof lastVal === 'number' && lastVal > 0 ? Math.min(lastVal, MAX_TRACKED_PARAM) : 0
  state.inSubparam = '_digitIsSub' in p && p._digitIsSub === true
  state.rejectDigits = '_rejectDigits' in p && p._rejectDigits === true
  if (state.rejectDigits && lastVal === DEC_SYNC_MODE) {
    state.saw2026 = true
  }
}

function readUtf8Interim(core: object | null): number[] {
  const interim: number[] = []
  const inputHandler = getObjectProp(core, '_inputHandler')
  const utf8 = getObjectProp(inputHandler, '_utf8Decoder')
  if (utf8 && 'interim' in utf8 && utf8.interim instanceof Uint8Array) {
    for (let i = 0; i < utf8.interim.length && utf8.interim[i] !== 0; i++) {
      interim.push(utf8.interim[i])
    }
  }
  return interim
}

function scanPendingWriteBuffer(core: object | null, state: SyncScanState): boolean {
  const wb = getObjectProp(core, '_writeBuffer')
  if (!wb || !('_writeBuffer' in wb) || !Array.isArray(wb._writeBuffer)) {
    return false
  }
  const writeList = wb._writeBuffer
  const offset =
    '_bufferOffset' in wb && typeof wb._bufferOffset === 'number' && wb._bufferOffset > 0
      ? wb._bufferOffset
      : 0
  if (offset >= writeList.length) {
    return false
  }

  let utf8Interim: number[] | null = null
  let startIdx = offset
  const scanItem = (item: unknown): boolean => {
    if (typeof item === 'string') {
      return item.length > 0 && stringContainsSyncOpen(item, state)
    }
    if (item instanceof Uint8Array) {
      utf8Interim ??= readUtf8Interim(core)
      const decoded = decodeXtermUtf8Bytes(item, utf8Interim)
      return decoded.length > 0 && stringContainsSyncOpen(decoded, state)
    }
    return false
  }

  // If paused mid-write in an async handler, scan only the unparsed _parseBuffer suffix + remaining large-write blocks.
  if ('_isAwaitingAsyncHandler' in wb && wb._isAwaitingAsyncHandler === true) {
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
      if (
        codepointsContainSyncOpen(
          parseBuffer,
          Math.max(0, chunkPos + 1),
          Math.min(decodedLength, parseBuffer.length),
          state
        )
      ) {
        return true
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
      if (tail !== null && scanItem(tail)) {
        return true
      }
      startIdx = offset + 1
    }
  }

  for (let i = startIdx; i < writeList.length; i++) {
    if (scanItem(writeList[i])) {
      return true
    }
  }
  return false
}

/** True when a live (uncollapsed) WebGL pane is latched in or has a queued DEC-2026 synchronized-output frame. */
export function isPaneHoldingSynchronizedFrame(pane: ManagedPaneInternal): boolean {
  if (!pane.webglAddon || isTerminalWebglBackingReleased(pane.terminal)) {
    return false
  }
  if (pane.terminal?.modes?.synchronizedOutputMode) {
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
  const queued = queuedByTerminal.get(pane.terminal)
  const hasQueued = Boolean(queued && queued.chunkIndex < queued.chunks.length)
  if (!hasWriteBuffer && !hasQueued) {
    return false
  }

  const state: SyncScanState = {
    parseState: PARSE_GROUND,
    curParam: 0,
    paramCount: 1,
    inSubparam: false,
    rejectDigits: false,
    saw2026: false
  }
  seedStateFromXtermParser(core, state)

  if (hasWriteBuffer && scanPendingWriteBuffer(core, state)) {
    return true
  }
  if (queued && hasQueued) {
    for (let i = queued.chunkIndex; i < queued.chunks.length; i++) {
      if (stringContainsSyncOpen(queued.chunks[i].data, state)) {
        return true
      }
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
