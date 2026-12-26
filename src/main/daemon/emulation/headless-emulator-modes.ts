import type { Terminal } from '@xterm/headless'
import {
  readTerminalMouseEncoding,
  type TerminalMouseEncoding
} from '../../../shared/terminal/protocol/input-modes/terminal-mouse-encoding'
import type { TerminalModes } from '../protocol/terminal-modes'

// Empty-string barriers are lost by xterm 6.1 writeSync's truthiness loop (#6201); use a truthy zero-length Uint8Array.
const HEADLESS_PARSE_BARRIER = new Uint8Array(0)

export function writeHeadlessParseBarrier(terminal: Terminal, callback: () => void): void {
  terminal.write(HEADLESS_PARSE_BARRIER, callback)
}

export function flushHeadlessParseBarrier(
  terminal: Terminal,
  pendingAsyncWrites: number
): Promise<void> {
  return pendingAsyncWrites === 0
    ? Promise.resolve()
    : new Promise<void>((resolve) => terminal.write(HEADLESS_PARSE_BARRIER, resolve))
}

type BufferCellLike = {
  getChars(): string
  getWidth(): number
  isAttributeDefault(): boolean | number
  isProtected?(): number | boolean
}

type BufferLineLike = {
  length: number
  getCell(x: number, cell?: BufferCellLike): BufferCellLike | undefined
}

type SuspendGuardBuffer = {
  lines?: { length: number; get(index: number): BufferLineLike | undefined }
  savedCurAttrData?: { isProtected?(): number | boolean }
}

type TerminalCoreForModes = {
  writeSync?: unknown
  coreService?: { kittyKeyboard?: { flags?: number } }
  buffers?: { normal?: SuspendGuardBuffer; alt?: SuspendGuardBuffer }
  _inputHandler?: {
    _parser?: { currentState?: number }
    _curAttrData?: {
      isProtected?(): number | boolean
      extended?: { urlId?: number; _urlId?: number }
    }
    _stringDecoder?: { _interim?: number }
    _utf8Decoder?: { interim?: Uint8Array }
  }
}

function asModeCore(terminal: Terminal): TerminalCoreForModes | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads vendored @xterm/headless private _core fields guarded by runtime checks.
  return (terminal as Terminal & { _core?: TerminalCoreForModes })._core
}

export function readKittyKeyboardFlags(terminal: Terminal): number {
  const flags = asModeCore(terminal)?.coreService?.kittyKeyboard?.flags
  return typeof flags === 'number' ? flags : 0
}

// xterm lacks XTMODKEYS state; retain explicit zero after disarm to correct clients that missed it.
const modifyOtherKeysByTerminal = new WeakMap<Terminal, { level: number; armed: boolean }>()
const protectedContentByTerminal = new WeakMap<Terminal, boolean>()

type MouseModes = {
  mouseTrackingMode: NonNullable<TerminalModes['mouseTrackingMode']>
  mouseEncoding: TerminalMouseEncoding
}
const protocolParams = { x10: 9, vt200: 1000, drag: 1002, any: 1003 }
const encodingParams = { sgr: 1006, 'sgr-pixels': 1016 }
const mouseParams = new Set([...Object.values(protocolParams), ...Object.values(encodingParams)])
const retainedMouseModes = new WeakMap<Terminal, MouseModes>()

function readMouseModes(terminal: Terminal): MouseModes {
  const tracking = terminal.modes.mouseTrackingMode
  const encoding = readTerminalMouseEncoding(terminal)
  const retained = terminal.buffer.active.type === 'alternate' && retainedMouseModes.get(terminal)
  return {
    mouseTrackingMode: retained && tracking === 'none' ? retained.mouseTrackingMode : tracking,
    mouseEncoding: retained && encoding === 'default' ? retained.mouseEncoding : encoding
  }
}

// xterm clears the entire family on any DECRST, even ?1000l while ?1003 is active.
function retainAlternateMouseModes(terminal: Terminal, params: (number | number[])[]): void {
  let resetsMouse = false
  for (const param of params) {
    if (param === 47 || param === 1047 || param === 1049) {
      retainedMouseModes.delete(terminal)
      return
    }
    resetsMouse ||= typeof param === 'number' && mouseParams.has(param)
  }
  if (!resetsMouse || terminal.buffer.active.type !== 'alternate') {
    return
  }
  const mouse = readMouseModes(terminal)
  const { mouseTrackingMode, mouseEncoding } = mouse
  if (mouseTrackingMode !== 'none' && params.includes(protocolParams[mouseTrackingMode])) {
    mouse.mouseTrackingMode = 'none'
  }
  if (mouseEncoding !== 'default' && params.includes(encodingParams[mouseEncoding])) {
    mouse.mouseEncoding = 'default'
  }
  if (mouse.mouseTrackingMode === 'none' && mouse.mouseEncoding === 'default') {
    retainedMouseModes.delete(terminal)
  } else {
    retainedMouseModes.set(terminal, mouse)
  }
}

export function readModifyOtherKeysState(
  terminal: Terminal
): { level: number; armed: boolean } | undefined {
  return modifyOtherKeysByTerminal.get(terminal)
}

export function restoreModifyOtherKeysState(terminal: Terminal, level: number): void {
  const existing = modifyOtherKeysByTerminal.get(terminal)
  if (existing) {
    existing.level = level
    existing.armed = true
  } else {
    modifyOtherKeysByTerminal.set(terminal, { level, armed: true })
  }
}

export function installParserHooks(terminal: Terminal): void {
  trackModifyOtherKeys(terminal)
  trackProtectedContent(terminal)
}

function trackModifyOtherKeys(terminal: Terminal): void {
  const state = { level: 0, armed: false }
  modifyOtherKeysByTerminal.set(terminal, state)
  // Return false to preserve xterm handlers, including RIS.
  terminal.parser.registerCsiHandler({ prefix: '>', final: 'm' }, (params) => {
    if (params[0] === 4) {
      const value = params[1]
      state.level = typeof value === 'number' ? value : 0
      state.armed ||= state.level > 0
    }
    return false
  })
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    retainAlternateMouseModes(terminal, params)
    return false
  })
  terminal.parser.registerEscHandler({ final: 'c' }, () => {
    state.level = 0
    retainedMouseModes.delete(terminal)
    return false
  })
}

/** Track DECSCA (`CSI Pn " q`) in O(1) so panes with protected cells defer suspension. */
function trackProtectedContent(terminal: Terminal): void {
  protectedContentByTerminal.set(terminal, false)
  terminal.parser.registerCsiHandler({ intermediates: '"', final: 'q' }, (params) => {
    if (params[0] === 1) {
      protectedContentByTerminal.set(terminal, true)
    }
    return false
  })
  terminal.parser.registerEscHandler({ final: 'c' }, () => {
    protectedContentByTerminal.set(terminal, false)
    return false
  })
}

function bufferHasClippedColumns(
  buf: SuspendGuardBuffer | undefined,
  cols: number,
  scratchCell: BufferCellLike
): boolean {
  const lines = buf?.lines
  if (!lines) {
    return false
  }
  // Scan all lines (including scrollback) so non-reflowing Windows buffers keep clipped columns intact.
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines.get(i)
    if (!line || line.length <= cols) {
      continue
    }
    for (let x = cols; x < line.length; x += 1) {
      const cell = line.getCell(x, scratchCell)
      if (cell && (cell.getChars() !== '' || cell.getWidth() === 0 || !cell.isAttributeDefault())) {
        return true
      }
    }
  }
  return false
}

function bufferHasProtectedCells(
  buf: SuspendGuardBuffer | undefined,
  scratchCell: BufferCellLike
): boolean {
  const lines = buf?.lines
  if (!lines) {
    return false
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines.get(i)
    if (!line) {
      continue
    }
    for (let x = 0; x < line.length; x += 1) {
      const cell = line.getCell(x, scratchCell)
      if (cell?.isProtected?.()) {
        return true
      }
    }
  }
  return false
}

export function canSuspendHeadlessTerminal(
  terminal: Terminal,
  disposed: boolean,
  pendingAsyncWrites: number
): boolean {
  const core = asModeCore(terminal)
  if (
    disposed ||
    pendingAsyncWrites !== 0 ||
    terminal.modes.synchronizedOutputMode ||
    typeof core?.writeSync !== 'function'
  ) {
    return false
  }
  // Defer while the VT parser is mid-escape (CSI/C1/OSC/DCS) or holding a split UTF-16/UTF-8 sequence.
  const inputHandler = core._inputHandler
  const parserState = inputHandler?._parser?.currentState
  if (typeof parserState === 'number' && parserState !== 0) {
    return false
  }
  if (
    (typeof inputHandler?._stringDecoder?._interim === 'number' &&
      inputHandler._stringDecoder._interim !== 0) ||
    Boolean(inputHandler?._utf8Decoder?.interim?.[0])
  ) {
    return false
  }
  if (
    inputHandler?._curAttrData?.isProtected?.() ||
    core.buffers?.normal?.savedCurAttrData?.isProtected?.() ||
    core.buffers?.alt?.savedCurAttrData?.isProtected?.() ||
    Boolean(
      inputHandler?._curAttrData?.extended?.urlId || inputHandler?._curAttrData?.extended?._urlId
    )
  ) {
    return false
  }
  // Allocate a fresh private CellData via the public API; internal buf.getNullCell() returns a shared singleton.
  const scratchCell: BufferCellLike = terminal.buffer.active.getNullCell()
  if (protectedContentByTerminal.get(terminal) === true) {
    if (
      bufferHasProtectedCells(core.buffers?.alt, scratchCell) ||
      bufferHasProtectedCells(core.buffers?.normal, scratchCell)
    ) {
      return false
    }
    protectedContentByTerminal.set(terminal, false)
  }
  return (
    !bufferHasClippedColumns(core.buffers?.alt, terminal.cols, scratchCell) &&
    !bufferHasClippedColumns(core.buffers?.normal, terminal.cols, scratchCell)
  )
}

export function readTerminalModes(terminal: Terminal): TerminalModes {
  const buffer = terminal.buffer.active
  const { mouseTrackingMode, mouseEncoding } = readMouseModes(terminal)
  const modifyOtherKeys = modifyOtherKeysByTerminal.get(terminal)
  return {
    bracketedPaste: terminal.modes.bracketedPasteMode,
    mouseTracking: mouseTrackingMode !== 'none',
    mouseTrackingMode,
    sgrMouseMode: mouseEncoding === 'sgr',
    sgrMousePixelsMode: mouseEncoding === 'sgr-pixels',
    focusReporting: terminal.modes.sendFocusMode,
    applicationCursor: buffer.type === 'normal' ? terminal.modes.applicationCursorKeysMode : false,
    alternateScreen: buffer.type === 'alternate',
    kittyKeyboardFlags: readKittyKeyboardFlags(terminal),
    ...(modifyOtherKeys?.armed ? { modifyOtherKeys: modifyOtherKeys.level } : {})
  }
}
