import type { Terminal } from '@xterm/headless'
import { readTerminalMouseEncoding } from '../../../shared/terminal/protocol/input-modes/terminal-mouse-encoding'
import type { TerminalModes } from '../protocol/terminal-modes'

type KittyKeyboardCore = {
  flags?: number
  mainFlags?: number
  altFlags?: number
  mainStack?: number[]
  altStack?: number[]
}

type BufferInternals = {
  scrollTop?: number
  scrollBottom?: number
  savedX?: number
  savedY?: number
  savedOriginMode?: boolean
  ybase?: number
}

type TerminalWithInternalModes = Terminal & {
  // Kitty flags, writeSync, and per-buffer state are absent from public xterm typings.
  _core?: {
    writeSync?: unknown
    coreService?: { kittyKeyboard?: KittyKeyboardCore }
    buffers?: { normal?: BufferInternals; alt?: BufferInternals }
  }
}

function asInternalTerminal(terminal: Terminal): TerminalWithInternalModes {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads vendored @xterm/headless private _core fields guarded by runtime checks.
  return terminal as TerminalWithInternalModes
}

export type HeadlessEmulatorExtraSuspendState = {
  kitty?: {
    flags: number
    mainFlags: number
    altFlags: number
    mainStack: number[]
    altStack: number[]
  }
  modifyOtherKeys?: { level: number; armed: boolean }
  normalScrollRegion?: { top: number; bottom: number }
  normalSavedCursor?: { x: number; y: number; originMode: boolean }
  altSavedCursor?: { x: number; y: number; originMode: boolean }
}

function readBufferSavedCursor(
  buf: BufferInternals | undefined
): { x: number; y: number; originMode: boolean } | undefined {
  if (
    !buf ||
    typeof buf.savedX !== 'number' ||
    typeof buf.savedY !== 'number' ||
    typeof buf.ybase !== 'number'
  ) {
    return undefined
  }
  const y = Math.max(0, buf.savedY - buf.ybase)
  if (buf.savedX === 0 && y === 0 && buf.savedOriginMode !== true) {
    return undefined
  }
  return { x: buf.savedX, y, originMode: buf.savedOriginMode === true }
}

function applyBufferSavedCursor(
  buf: BufferInternals | undefined,
  saved: { x: number; y: number; originMode: boolean } | undefined
): void {
  if (!buf || !saved || typeof buf.ybase !== 'number') {
    return
  }
  buf.savedX = saved.x
  buf.savedY = buf.ybase + saved.y
  buf.savedOriginMode = saved.originMode
}

export function canSuspendHeadlessTerminal(
  terminal: Terminal,
  disposed: boolean,
  pendingAsyncWrites: number
): boolean {
  const core = asInternalTerminal(terminal)._core
  return (
    !disposed &&
    pendingAsyncWrites === 0 &&
    !terminal.modes.synchronizedOutputMode &&
    typeof core?.writeSync === 'function'
  )
}

export function readKittyKeyboardFlags(terminal: Terminal): number {
  const flags = asInternalTerminal(terminal)._core?.coreService?.kittyKeyboard?.flags
  return typeof flags === 'number' ? flags : 0
}

// xterm lacks XTMODKEYS state; retain explicit zero after disarm to correct clients that missed it.
const modifyOtherKeysByTerminal = new WeakMap<Terminal, { level: number; armed: boolean }>()

export function readHeadlessExtraSuspendState(
  terminal: Terminal
): HeadlessEmulatorExtraSuspendState {
  const core = asInternalTerminal(terminal)._core
  const state: HeadlessEmulatorExtraSuspendState = {}
  const kitty = core?.coreService?.kittyKeyboard
  if (kitty && typeof kitty.flags === 'number') {
    state.kitty = {
      flags: kitty.flags,
      mainFlags: typeof kitty.mainFlags === 'number' ? kitty.mainFlags : 0,
      altFlags: typeof kitty.altFlags === 'number' ? kitty.altFlags : 0,
      mainStack: Array.isArray(kitty.mainStack) ? kitty.mainStack.slice() : [],
      altStack: Array.isArray(kitty.altStack) ? kitty.altStack.slice() : []
    }
  }
  const mok = modifyOtherKeysByTerminal.get(terminal)
  if (mok?.armed) {
    state.modifyOtherKeys = { level: mok.level, armed: true }
  }
  const normal = core?.buffers?.normal
  if (normal && typeof normal.scrollTop === 'number' && typeof normal.scrollBottom === 'number') {
    if (normal.scrollTop !== 0 || normal.scrollBottom !== terminal.rows - 1) {
      state.normalScrollRegion = { top: normal.scrollTop, bottom: normal.scrollBottom }
    }
  }
  const normalSavedCursor = readBufferSavedCursor(normal)
  if (normalSavedCursor) {
    state.normalSavedCursor = normalSavedCursor
  }
  const altSavedCursor = readBufferSavedCursor(core?.buffers?.alt)
  if (altSavedCursor) {
    state.altSavedCursor = altSavedCursor
  }
  return state
}

export function restoreHeadlessExtraSuspendState(
  terminal: Terminal,
  extra: HeadlessEmulatorExtraSuspendState | undefined
): void {
  if (!extra) {
    return
  }
  const core = asInternalTerminal(terminal)._core
  const kitty = core?.coreService?.kittyKeyboard
  if (extra.kitty && kitty) {
    kitty.flags = extra.kitty.flags
    kitty.mainFlags = extra.kitty.mainFlags
    kitty.altFlags = extra.kitty.altFlags
    kitty.mainStack = extra.kitty.mainStack.slice()
    kitty.altStack = extra.kitty.altStack.slice()
  }
  if (extra.modifyOtherKeys?.armed) {
    const existing = modifyOtherKeysByTerminal.get(terminal)
    if (existing) {
      existing.level = extra.modifyOtherKeys.level
      existing.armed = true
    } else {
      modifyOtherKeysByTerminal.set(terminal, {
        level: extra.modifyOtherKeys.level,
        armed: true
      })
    }
  }
  const normal = core?.buffers?.normal
  if (normal && extra.normalScrollRegion) {
    normal.scrollTop = extra.normalScrollRegion.top
    normal.scrollBottom = extra.normalScrollRegion.bottom
  }
  applyBufferSavedCursor(normal, extra.normalSavedCursor)
  applyBufferSavedCursor(core?.buffers?.alt, extra.altSavedCursor)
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
