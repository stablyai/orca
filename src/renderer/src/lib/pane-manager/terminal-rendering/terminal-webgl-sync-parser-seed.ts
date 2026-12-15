import {
  ASCII_QUESTION,
  DEC_SYNC_MODE,
  MAX_TRACKED_PARAM,
  PARSE_CSI_ENTRY,
  PARSE_ESC,
  PARSE_PRIV_CSI_PARAM,
  XTERM_MAX_PARAMS,
  type SyncScanState
} from './terminal-webgl-sync-escape-scanner'

const XTERM_STATE_ESC = 1
const XTERM_STATE_CSI_ENTRY = 3
const XTERM_STATE_CSI_PARAM = 4

export function getNumProp(obj: object | null, key: string): number | null {
  if (!obj || !(key in obj)) {
    return null
  }
  const value = Reflect.get(obj, key)
  return typeof value === 'number' ? value : null
}

export function getObjectProp(obj: unknown, key: string): object | null {
  if (!obj || typeof obj !== 'object' || !(key in obj)) {
    return null
  }
  const value = Reflect.get(obj, key)
  return value && typeof value === 'object' ? value : null
}

export function seedStateFromXtermParser(core: object | null, state: SyncScanState): void {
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

export function readUtf8Interim(core: object | null): number[] {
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
