/** Headless xterm lacks a theme service; answer from renderer attributes with per-PTY OSC color overrides. */
import type { Terminal } from '@xterm/headless'
import {
  formatXColorRgbSpec,
  parseXColorSpec,
  terminalColorSchemeReport,
  TERMINAL_VIEW_ANSI_COLOR_COUNT,
  type TerminalColorState,
  type TerminalViewAttributes,
  type TerminalViewRgb
} from '../../../shared/terminal/protocol/queries/terminal-view-attributes'
import {
  SPECIAL_COLOR_IDENTS,
  type TerminalOscSpecialColorSlot
} from '../../../shared/terminal/protocol/queries/terminal-osc-appearance-query'
import {
  MODE_2031_PRIVATE_MODE,
  mode2031DecrpmReply
} from '../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import { installProgramStatusQueryResponder } from '../../../shared/program-status/query-responder'

type ViewAttributeParser = Pick<Terminal['parser'], 'registerOscHandler' | 'registerCsiHandler'>

export type TerminalViewAttributeResponderDeps = {
  parser: ViewAttributeParser
  /** No renderer attributes means silence for color/scheme queries; fabricated defaults can report the wrong theme. */
  getBaseAttributes: () => TerminalViewAttributes | null
  /** Must already be replay/forwarding-window gated by the caller. */
  emitReply: (reply: string) => void
}

export type TerminalViewAttributeResponder = {
  /** Clear OSC overrides on changed renderer attributes, matching visible xterm theme replacement. */
  clearColorOverrides: () => void
  /** Sets and resets for every slot touched since the last clear; serialized images never carry them. */
  exportColorState: () => TerminalColorState | undefined
}

// Extra OSC 10/11/12 parameters address consecutive slots: OSC 10;?;? queries foreground then background.
const SPECIAL_COLOR_SLOTS: TerminalOscSpecialColorSlot[] = ['foreground', 'background', 'cursor']

function isValidColorIndex(value: number): boolean {
  return value >= 0 && value < TERMINAL_VIEW_ANSI_COLOR_COUNT
}

export function installTerminalViewAttributeResponder(
  deps: TerminalViewAttributeResponderDeps
): TerminalViewAttributeResponder {
  // Preserve per-PTY OSC colors across visibility changes even though snapshot replay loses visible palette mutations.
  // null records a reset, so a restore can undo an override the renderer still holds; untouched slots stay unknown.
  const ansiOverrides = new Map<number, TerminalViewRgb | null>()
  const specialOverrides = new Map<TerminalOscSpecialColorSlot, TerminalViewRgb | null>()
  let ansiPaletteReset = false
  let mode2031Subscribed = false

  const reportColor = (ident: string, rgb: TerminalViewRgb): void => {
    // Match renderer xterm replies byte-for-byte: ST termination and 16-bit channels.
    deps.emitReply(`\x1b]${ident};${formatXColorRgbSpec(rgb)}\x1b\\`)
  }

  const handleSpecialColor = (data: string, offset: number): boolean => {
    const slots = data.split(';')
    for (let i = 0; i < slots.length; ++i, ++offset) {
      if (offset >= SPECIAL_COLOR_SLOTS.length) {
        break
      }
      const slot = SPECIAL_COLOR_SLOTS[offset]
      if (slots[i] === '?') {
        const base = deps.getBaseAttributes()
        if (base) {
          reportColor(SPECIAL_COLOR_IDENTS[slot], specialOverrides.get(slot) ?? base[slot])
        }
      } else {
        const rgb = parseXColorSpec(slots[i])
        if (rgb) {
          specialOverrides.set(slot, rgb)
        }
      }
    }
    // Consume the query because the headless core emits color events without a reply handler.
    return true
  }

  deps.parser.registerOscHandler(4, (data) => {
    const slots = data.split(';')
    while (slots.length > 1) {
      const idx = slots.shift() as string
      const spec = slots.shift() as string
      if (!/^\d+$/.test(idx)) {
        continue
      }
      const index = Number.parseInt(idx, 10)
      if (!isValidColorIndex(index)) {
        continue
      }
      if (spec === '?') {
        const base = deps.getBaseAttributes()
        if (base) {
          reportColor(`4;${index}`, ansiOverrides.get(index) ?? base.ansi[index])
        }
      } else {
        const rgb = parseXColorSpec(spec)
        if (rgb) {
          ansiOverrides.set(index, rgb)
        }
      }
    }
    return true
  })
  installProgramStatusQueryResponder({ parser: deps.parser, emitReply: deps.emitReply })
  deps.parser.registerOscHandler(10, (data) => handleSpecialColor(data, 0))
  deps.parser.registerOscHandler(11, (data) => handleSpecialColor(data, 1))
  deps.parser.registerOscHandler(12, (data) => handleSpecialColor(data, 2))

  // Removing OSC overrides restores the renderer’s pushed theme colors.
  deps.parser.registerOscHandler(104, (data) => {
    if (!data) {
      ansiOverrides.clear()
      ansiPaletteReset = true
      return true
    }
    for (const slot of data.split(';')) {
      if (/^\d+$/.test(slot)) {
        const index = Number.parseInt(slot, 10)
        if (isValidColorIndex(index)) {
          ansiOverrides.set(index, null)
        }
      }
    }
    return true
  })
  deps.parser.registerOscHandler(110, () => {
    specialOverrides.set('foreground', null)
    return true
  })
  deps.parser.registerOscHandler(111, () => {
    specialOverrides.set('background', null)
    return true
  })
  deps.parser.registerOscHandler(112, () => {
    specialOverrides.set('cursor', null)
    return true
  })

  deps.parser.registerCsiHandler({ prefix: '?', final: 'n' }, (params) => {
    if (params[0] !== 996) {
      return false
    }
    const base = deps.getBaseAttributes()
    if (base) {
      // xterm derives ?996n from current OSC-mutated color luminance, not the app’s colorSchemeMode.
      deps.emitReply(
        terminalColorSchemeReport(
          specialOverrides.get('foreground') ?? base.foreground,
          specialOverrides.get('background') ?? base.background
        )
      )
    }
    return true
  })

  // Track DECSET/DECRST 2031 passively (returning false so combined sequences still reach xterm)
  // and answer DECRQM ?2031$p, which @xterm/headless requestMode() omits (returning NOT_RECOGNIZED).
  deps.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
    if (params.includes(MODE_2031_PRIVATE_MODE)) {
      mode2031Subscribed = true
    }
    return false
  })
  deps.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    if (params.includes(MODE_2031_PRIVATE_MODE)) {
      mode2031Subscribed = false
    }
    return false
  })
  deps.parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, (params) => {
    if (params.length !== 1 || params[0] !== MODE_2031_PRIVATE_MODE) {
      return false
    }
    deps.emitReply(mode2031DecrpmReply(mode2031Subscribed))
    return true
  })

  return {
    clearColorOverrides: () => {
      ansiOverrides.clear()
      specialOverrides.clear()
      ansiPaletteReset = false
    },
    exportColorState: () =>
      ansiPaletteReset || ansiOverrides.size > 0 || specialOverrides.size > 0
        ? { ansiReset: ansiPaletteReset, ansi: [...ansiOverrides], special: [...specialOverrides] }
        : undefined
  }
}
