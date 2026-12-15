import type { Terminal } from '@xterm/headless'
import type { TerminalOscLinkRange } from '../../../shared/terminal/links/terminal-osc-link-ranges'
import { readModifyOtherKeysState, restoreModifyOtherKeysState } from './headless-emulator-modes'

type CharsetMap = Record<string, string>

type KittyKeyboardCore = {
  flags?: number
  mainFlags?: number
  altFlags?: number
  mainStack?: number[]
  altStack?: number[]
}

type ExtendedAttrCore = {
  _ext?: number
  clone?(): ExtendedAttrCore
}

type SavedAttrDataCore = {
  fg?: number
  bg?: number
  extended?: ExtendedAttrCore
}

type BufferInternals = {
  x?: number
  y?: number
  scrollTop?: number
  scrollBottom?: number
  savedX?: number
  savedY?: number
  savedOriginMode?: boolean
  savedWraparoundMode?: boolean
  savedCurAttrData?: SavedAttrDataCore
  savedCharset?: CharsetMap | undefined
  savedCharsets?: (CharsetMap | undefined)[]
  savedGlevel?: number
  tabs?: Record<number, boolean>
  ybase?: number
}

type CharsetServiceCore = {
  glevel?: number
  charset?: CharsetMap | undefined
  _charsets?: (CharsetMap | undefined)[]
  setgLevel?(g: number): void
  setgCharset?(g: number, charset: CharsetMap | undefined): void
}

type TerminalInternalCore = {
  coreService?: { kittyKeyboard?: KittyKeyboardCore }
  buffers?: { active?: BufferInternals; normal?: BufferInternals; alt?: BufferInternals }
  _charsetService?: CharsetServiceCore
  _inputHandler?: {
    _parser?: { precedingJoinState?: number }
    _curAttrData?: SavedAttrDataCore
  }
}

type SavedCursorSnapshot = {
  x: number
  y: number
  originMode: boolean
  wraparoundMode: boolean
  curAttr?: { fg: number; bg: number; ext: number }
  charset?: CharsetMap | null
  charsets?: (CharsetMap | null)[]
  glevel?: number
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
  convertEol?: boolean
  precedingJoinState?: number
  curAttr?: { fg: number; bg: number; ext: number }
  activeCursor?: { x: number; y: number }
  charset?: { glevel: number; charset: CharsetMap | null; charsets: (CharsetMap | null)[] }
  normalTabs?: number[]
  altTabs?: number[]
  normalScrollRegion?: { top: number; bottom: number }
  normalSavedCursor?: SavedCursorSnapshot
  altSavedCursor?: SavedCursorSnapshot
  /** Separately-supplied recovery OSC 8 ranges (not emitted into ANSI by xterm serialize). */
  restoredOscLinks?: TerminalOscLinkRange[]
}

function asCore(terminal: Terminal): TerminalInternalCore | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads vendored @xterm/headless private _core fields guarded by runtime checks.
  return (terminal as Terminal & { _core?: TerminalInternalCore })._core
}

function cloneCharset(map: CharsetMap | undefined): CharsetMap | null {
  return map ? { ...map } : null
}

function readTabs(buf: BufferInternals | undefined): number[] | undefined {
  if (!buf?.tabs) {
    return undefined
  }
  return Object.keys(buf.tabs)
    .filter((k) => buf.tabs?.[Number(k)])
    .map(Number)
    .filter(Number.isInteger)
}

function applyTabs(buf: BufferInternals | undefined, tabs: number[] | undefined): void {
  if (!buf || !tabs) {
    return
  }
  const map: Record<number, boolean> = {}
  for (const col of tabs) {
    map[col] = true
  }
  buf.tabs = map
}

function readSavedCursor(buf: BufferInternals | undefined): SavedCursorSnapshot | undefined {
  if (
    !buf ||
    typeof buf.savedX !== 'number' ||
    typeof buf.savedY !== 'number' ||
    typeof buf.ybase !== 'number'
  ) {
    return undefined
  }
  const attr = buf.savedCurAttrData
  return {
    x: buf.savedX,
    y: buf.savedY - buf.ybase,
    originMode: buf.savedOriginMode === true,
    wraparoundMode: buf.savedWraparoundMode !== false,
    ...(attr && typeof attr.fg === 'number' && typeof attr.bg === 'number'
      ? { curAttr: { fg: attr.fg, bg: attr.bg, ext: attr.extended?._ext ?? 0 } }
      : {}),
    charset: cloneCharset(buf.savedCharset),
    ...(Array.isArray(buf.savedCharsets)
      ? { charsets: buf.savedCharsets.map((cs) => cloneCharset(cs)) }
      : {}),
    ...(typeof buf.savedGlevel === 'number' ? { glevel: buf.savedGlevel } : {})
  }
}

function applyAttrData(
  target: SavedAttrDataCore | undefined,
  saved: { fg: number; bg: number; ext: number } | undefined
): void {
  if (!target || !saved) {
    return
  }
  target.fg = saved.fg
  // Keep saved.bg verbatim (do not call updateExtended): DECSC/DECRC tracks HAS_EXTENDED independently of extended._ext.
  target.bg = saved.bg
  if (target.extended) {
    if (typeof target.extended.clone === 'function') {
      target.extended = target.extended.clone()
    }
    target.extended._ext = saved.ext
  }
}

function applySavedCursor(
  buf: BufferInternals | undefined,
  saved: SavedCursorSnapshot | undefined
): void {
  if (!buf || !saved || typeof buf.ybase !== 'number') {
    return
  }
  buf.savedX = saved.x
  buf.savedY = Math.max(0, buf.ybase + saved.y)
  buf.savedOriginMode = saved.originMode
  buf.savedWraparoundMode = saved.wraparoundMode
  applyAttrData(buf.savedCurAttrData, saved.curAttr)
  if (saved.charset !== undefined) {
    buf.savedCharset = saved.charset ? { ...saved.charset } : undefined
  }
  if (saved.charsets) {
    buf.savedCharsets = saved.charsets.map((cs) => (cs ? { ...cs } : undefined))
  }
  if (saved.glevel !== undefined) {
    buf.savedGlevel = saved.glevel
  }
}

export function readHeadlessExtraSuspendState(
  terminal: Terminal,
  restoredOscLinks?: readonly TerminalOscLinkRange[]
): HeadlessEmulatorExtraSuspendState {
  const core = asCore(terminal)
  const state: HeadlessEmulatorExtraSuspendState =
    restoredOscLinks && restoredOscLinks.length > 0
      ? { restoredOscLinks: restoredOscLinks.slice() }
      : {}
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
  const mok = readModifyOtherKeysState(terminal)
  if (mok?.armed) {
    state.modifyOtherKeys = { level: mok.level, armed: true }
  }
  if (terminal.options.convertEol) {
    state.convertEol = true
  }
  const pjs = core?._inputHandler?._parser?.precedingJoinState
  if (typeof pjs === 'number') {
    state.precedingJoinState = pjs
  }
  const curAttr = core?._inputHandler?._curAttrData
  if (curAttr && typeof curAttr.fg === 'number' && typeof curAttr.bg === 'number') {
    state.curAttr = { fg: curAttr.fg, bg: curAttr.bg, ext: curAttr.extended?._ext ?? 0 }
  }
  const active = core?.buffers?.active
  if (active && typeof active.x === 'number' && typeof active.y === 'number') {
    state.activeCursor = { x: active.x, y: active.y }
  }
  const cs = core?._charsetService
  if (cs && (cs.charset || cs.glevel || Boolean(cs._charsets?.length))) {
    state.charset = {
      glevel: typeof cs.glevel === 'number' ? cs.glevel : 0,
      charset: cloneCharset(cs.charset),
      charsets: Array.isArray(cs._charsets) ? cs._charsets.map((c) => cloneCharset(c)) : []
    }
  }
  const normal = core?.buffers?.normal
  const alt = core?.buffers?.alt
  const normalTabs = readTabs(normal)
  if (normalTabs) {
    state.normalTabs = normalTabs
  }
  const altTabs = readTabs(alt)
  if (altTabs) {
    state.altTabs = altTabs
  }
  if (normal && typeof normal.scrollTop === 'number' && typeof normal.scrollBottom === 'number') {
    if (normal.scrollTop !== 0 || normal.scrollBottom !== terminal.rows - 1) {
      state.normalScrollRegion = { top: normal.scrollTop, bottom: normal.scrollBottom }
    }
  }
  // Always capture saved cursor registers (including home 0,0) so ?47h/?1047h replays never clobber them.
  state.normalSavedCursor = readSavedCursor(normal)
  state.altSavedCursor = readSavedCursor(alt)
  return state
}

export function restoreHeadlessExtraSuspendState(
  terminal: Terminal,
  extra: HeadlessEmulatorExtraSuspendState | undefined
): void {
  if (!extra) {
    return
  }
  const core = asCore(terminal)
  const kitty = core?.coreService?.kittyKeyboard
  if (extra.kitty && kitty) {
    kitty.flags = extra.kitty.flags
    kitty.mainFlags = extra.kitty.mainFlags
    kitty.altFlags = extra.kitty.altFlags
    kitty.mainStack = extra.kitty.mainStack.slice()
    kitty.altStack = extra.kitty.altStack.slice()
  }
  if (extra.modifyOtherKeys?.armed) {
    restoreModifyOtherKeysState(terminal, extra.modifyOtherKeys.level)
  }
  if (extra.convertEol) {
    terminal.options.convertEol = true
  }
  const cs = core?._charsetService
  if (extra.charset && cs) {
    extra.charset.charsets.forEach((entry, index) => {
      cs.setgCharset?.(index, entry ? { ...entry } : undefined)
    })
    cs.setgLevel?.(extra.charset.glevel)
    cs.charset = extra.charset.charset ? { ...extra.charset.charset } : undefined
  }
  const normal = core?.buffers?.normal
  const alt = core?.buffers?.alt
  applyTabs(normal, extra.normalTabs)
  applyTabs(alt, extra.altTabs)
  if (normal && extra.normalScrollRegion) {
    normal.scrollTop = extra.normalScrollRegion.top
    normal.scrollBottom = extra.normalScrollRegion.bottom
  }
  applySavedCursor(normal, extra.normalSavedCursor)
  applySavedCursor(alt, extra.altSavedCursor)
  // Restore exact live pen (preserving replayed OSC 8 urlId) so open links do not leak SGR underline and latent SGR 58 survives.
  applyAttrData(core?._inputHandler?._curAttrData, extra.curAttr)
  const active = core?.buffers?.active
  if (active && extra.activeCursor) {
    active.x = extra.activeCursor.x
    active.y = extra.activeCursor.y
  }
  if (core?._inputHandler?._parser) {
    core._inputHandler._parser.precedingJoinState = extra.precedingJoinState ?? 0
  }
}
