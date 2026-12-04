import type { Terminal } from '@xterm/headless'
import { readTerminalMouseEncoding } from '../../../shared/terminal/protocol/input-modes/terminal-mouse-encoding'
import type { TerminalModes } from '../protocol/terminal-modes'

type BufferCellLike = {
  getChars(): string
  isAttributeDefault(): boolean | number
}

type BufferLineLike = {
  length: number
  getCell(x: number, cell?: BufferCellLike): BufferCellLike | undefined
}

type SuspendGuardBuffer = {
  ybase?: number
  getNullCell?(): BufferCellLike
  lines?: { length: number; get(index: number): BufferLineLike | undefined }
}

type TerminalCoreForModes = {
  writeSync?: unknown
  coreService?: { kittyKeyboard?: { flags?: number } }
  buffers?: { normal?: SuspendGuardBuffer; alt?: SuspendGuardBuffer }
  _inputHandler?: {
    _parser?: { currentState?: number }
    _curAttrData?: { isProtected?(): number | boolean }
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

export function trackModifyOtherKeys(terminal: Terminal): void {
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
  terminal.parser.registerEscHandler({ final: 'c' }, () => {
    state.level = 0
    return false
  })
}

/** Track DECSCA (`CSI Pn " q`) in O(1) so panes with protected cells defer suspension. */
export function trackProtectedContent(terminal: Terminal): void {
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

function bufferHasClippedColumns(buf: SuspendGuardBuffer | undefined, cols: number): boolean {
  const lines = buf?.lines
  if (!lines) {
    return false
  }
  const reusable = buf.getNullCell?.()
  const start = Math.max(0, buf.ybase ?? 0)
  for (let i = start; i < lines.length; i += 1) {
    const line = lines.get(i)
    if (!line || line.length <= cols) {
      continue
    }
    for (let x = cols; x < line.length; x += 1) {
      const cell = line.getCell(x, reusable)
      if (cell && (cell.getChars() !== '' || !cell.isAttributeDefault())) {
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
  // Defer while the VT parser is mid-escape (CSI/C1/OSC/DCS) so partial sequences never replay twice.
  const parserState = core._inputHandler?._parser?.currentState
  if (typeof parserState === 'number' && parserState !== 0) {
    return false
  }
  if (
    protectedContentByTerminal.get(terminal) === true ||
    Boolean(core._inputHandler?._curAttrData?.isProtected?.())
  ) {
    return false
  }
  return (
    !bufferHasClippedColumns(core.buffers?.alt, terminal.cols) &&
    !bufferHasClippedColumns(core.buffers?.normal, terminal.cols)
  )
}

export function readTerminalModes(terminal: Terminal): TerminalModes {
  const buffer = terminal.buffer.active
  const mouseTrackingMode = terminal.modes.mouseTrackingMode
  const mouseEncoding = readTerminalMouseEncoding(terminal)
  const modifyOtherKeys = modifyOtherKeysByTerminal.get(terminal)
  return {
    bracketedPaste: terminal.modes.bracketedPasteMode,
    mouseTracking: mouseTrackingMode !== 'none',
    mouseTrackingMode,
    sgrMouseMode: mouseEncoding === 'sgr',
    sgrMousePixelsMode: mouseEncoding === 'sgr-pixels',
    applicationCursor: buffer.type === 'normal' ? terminal.modes.applicationCursorKeysMode : false,
    alternateScreen: buffer.type === 'alternate',
    kittyKeyboardFlags: readKittyKeyboardFlags(terminal),
    ...(modifyOtherKeys?.armed ? { modifyOtherKeys: modifyOtherKeys.level } : {})
  }
}
