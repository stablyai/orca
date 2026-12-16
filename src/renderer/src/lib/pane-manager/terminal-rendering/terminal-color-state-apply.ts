import type { Terminal } from '@xterm/xterm'
import {
  terminalViewRgbToCssHex,
  type TerminalColorState,
  type TerminalViewRgb
} from '../../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import type { TerminalOscSpecialColorSlot } from '../../../../../shared/terminal/protocol/queries/terminal-osc-appearance-query'
import { writeXtermParseBarrier } from '../terminal-output/xterm-parse-barrier'
import { runGuardedWriteCompletionStep } from '../terminal-output/xterm-write-callback-guard'

type XtermColor = { css: string; rgba: number }
type XtermColorSet = Record<TerminalOscSpecialColorSlot, XtermColor> & { ansi: XtermColor[] }
type XtermThemeService = {
  colors: XtermColorSet
  restoreColors: XtermColorSet
  modifyColors: (callback: (colors: XtermColorSet) => void) => void
}
type ColorSlot = number | TerminalOscSpecialColorSlot

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isXtermColorSet(value: unknown): value is XtermColorSet {
  return (
    isRecord(value) &&
    Array.isArray(value.ansi) &&
    isRecord(value.foreground) &&
    isRecord(value.background) &&
    isRecord(value.cursor)
  )
}

// xterm 6.1 has no public palette API; `_restoreColors` is what OSC 104/110-112 restore to.
function readXtermThemeService(terminal: Terminal): XtermThemeService | null {
  if (!('_core' in terminal) || !isRecord(terminal._core)) {
    return null
  }
  const service = terminal._core._themeService
  if (!isRecord(service)) {
    return null
  }
  const { colors, _restoreColors: restoreColors, modifyColors } = service
  if (
    !isXtermColorSet(colors) ||
    !isXtermColorSet(restoreColors) ||
    typeof modifyColors !== 'function'
  ) {
    return null
  }
  return {
    colors,
    restoreColors,
    modifyColors: (callback) => modifyColors.call(service, callback)
  }
}

function readSlot(colors: XtermColorSet, slot: ColorSlot): XtermColor | undefined {
  return typeof slot === 'number' ? colors.ansi[slot] : colors[slot]
}

// Same IColor that xterm's OSC 4/10/11/12 SET builds (channels.toColor).
function toXtermColor(rgb: TerminalViewRgb): XtermColor {
  const [r, g, b] = rgb
  return {
    css: terminalViewRgbToCssHex(rgb),
    rgba: ((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0
  }
}

/**
 * Applies main's OSC color state as one theme change once earlier writes parse. Writing it as OSC
 * bytes fires a theme change, and a WebGL atlas rebuild, per slot even when the color is unchanged.
 */
export function writeTerminalColorState(
  terminal: Terminal,
  state: TerminalColorState | undefined
): void {
  if (!state) {
    return
  }
  try {
    // Parse order keeps older queued bytes from overriding the state and newer live bytes winning.
    writeXtermParseBarrier(terminal, () =>
      runGuardedWriteCompletionStep('restore-color-state', () =>
        applyTerminalColorState(terminal, state)
      )
    )
  } catch {
    // Past xterm's discard watermark the replay writes before this were dropped too.
  }
}

function applyTerminalColorState(terminal: Terminal, state: TerminalColorState): void {
  const service = readXtermThemeService(terminal)
  if (!service) {
    return
  }
  const { colors, restoreColors } = service
  const targets = new Map<ColorSlot, XtermColor | undefined>()
  if (state.ansiReset) {
    restoreColors.ansi.forEach((color, index) => targets.set(index, color))
  }
  for (const [slot, rgb] of [...state.ansi, ...state.special]) {
    targets.set(slot, rgb ? toXtermColor(rgb) : readSlot(restoreColors, slot))
  }
  const changes: [ColorSlot, XtermColor][] = []
  for (const [slot, color] of targets) {
    if (color && readSlot(colors, slot)?.rgba !== color.rgba) {
      changes.push([slot, color])
    }
  }
  if (changes.length === 0) {
    return
  }
  service.modifyColors((mutable) => {
    for (const [slot, color] of changes) {
      if (typeof slot === 'number') {
        mutable.ansi[slot] = color
      } else {
        mutable[slot] = color
      }
    }
  })
}
