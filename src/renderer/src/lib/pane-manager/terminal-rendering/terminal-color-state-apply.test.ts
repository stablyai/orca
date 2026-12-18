// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalColorState } from '../../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import { writeXtermParseBarrier } from '../terminal-output/xterm-parse-barrier'
import { writeTerminalColorState } from './terminal-color-state-apply'

type ThemeServiceProbe = {
  colors: { foreground: unknown; background: unknown; cursor: unknown; ansi: unknown[] }
  onChangeColors: (listener: () => void) => void
}

function readThemeService(terminal: Terminal): ThemeServiceProbe {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm 6.1 CoreBrowserTerminal owns _themeService once opened.
  return (terminal as unknown as { _core: { _themeService: ThemeServiceProbe } })._core
    ._themeService
}

function openTerminal(): { terminal: Terminal; themeChanges: () => number } {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal()
  terminal.open(container)
  let count = 0
  // Each event is one WebGL atlas refresh (WebglRenderer._handleColorChange).
  readThemeService(terminal).onChangeColors(() => (count += 1))
  return { terminal, themeChanges: () => count }
}

function readColors(terminal: Terminal): ThemeServiceProbe['colors'] {
  const { colors } = readThemeService(terminal)
  return { ...colors, ansi: [...colors.ansi] }
}

function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

function parsed(terminal: Terminal): Promise<void> {
  return new Promise((resolve) => writeXtermParseBarrier(terminal, resolve))
}

function fullPalette(seed: number): TerminalColorState {
  return {
    ansiReset: false,
    ansi: Array.from({ length: 256 }, (_, i) => [i, [(i + seed) & 0xff, (i * 3) & 0xff, seed]]),
    special: [['background', [seed, 0x40, 0x60]]]
  }
}

describe('writeTerminalColorState', () => {
  beforeEach(() => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom has no canvas; xterm only measures text.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 10 })
    } as unknown as CanvasRenderingContext2D)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('changes nothing when the pane already shows the state, and a full palette in one change', async () => {
    const { terminal, themeChanges } = openTerminal()
    writeTerminalColorState(terminal, fullPalette(1))
    await parsed(terminal)
    const before = themeChanges()

    writeTerminalColorState(terminal, fullPalette(1))
    await parsed(terminal)
    expect(themeChanges() - before).toBe(0)

    writeTerminalColorState(terminal, fullPalette(2))
    await parsed(terminal)
    expect(themeChanges() - before).toBe(1)
  })

  it('leaves the pane with the colors xterm gets from the program’s own OSC bytes', async () => {
    const beforeHide =
      '\x1b]11;#204060\x07\x1b]4;1;#00ff00\x07\x1b]4;2;#0000ff\x07\x1b]12;#ffffff\x07'
    const live = openTerminal().terminal
    await write(
      live,
      `${beforeHide}\x1b]11;#406020\x07\x1b]104\x07\x1b]4;3;#123456\x07\x1b]112\x07`
    )
    const { terminal: restored, themeChanges } = openTerminal()
    await write(restored, beforeHide)
    const before = themeChanges()

    // Main's export for the bytes above (terminal-query-responder.test.ts).
    writeTerminalColorState(restored, {
      ansiReset: true,
      ansi: [[3, [0x12, 0x34, 0x56]]],
      special: [
        ['background', [0x40, 0x60, 0x20]],
        ['cursor', null]
      ]
    })
    await parsed(restored)

    expect(readColors(restored)).toEqual(readColors(live))
    expect(themeChanges() - before).toBe(1)
  })
})
