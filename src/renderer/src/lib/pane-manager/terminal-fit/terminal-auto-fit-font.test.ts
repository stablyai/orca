import { describe, expect, it } from 'vitest'
import {
  applyTerminalAutoFitFont,
  autoFitFontSizeFor,
  DEFAULT_TERMINAL_AUTO_FIT,
  resolveTerminalAutoFitConfig,
  setTerminalAutoFitConfig,
  setTerminalAutoFitPaused
} from './terminal-auto-fit-font'

setTerminalAutoFitConfig({ enabled: true, minColumns: 80, minFontSize: 9 })

/** A pane whose cell width is a whole number of pixels per font size, as xterm measures it. */
function fakePane(cellWidthBySize: Record<number, number>, base: number) {
  const pane = {
    terminal: { options: { fontSize: base, fontFamily: 'A' } },
    container: { clientWidth: 0 },
    fitAddon: {
      proposeDimensions: (): { cols: number; rows: number } | undefined => {
        const cell = cellWidthBySize[pane.terminal.options.fontSize]
        return cell ? { cols: Math.floor(pane.container.clientWidth / cell), rows: 24 } : undefined
      }
    }
  }
  return {
    pane,
    /** Appearance writing the user's size, as on settings change. */
    setUserSize(size: number) {
      pane.terminal.options.fontSize = autoFitFontSizeFor(pane.terminal, size)
    },
    /** Repeated fits at one width, returning the font size after each. */
    fits(width: number, count = 4): number[] {
      pane.container.clientWidth = width
      return Array.from({ length: count }, () => {
        applyTerminalAutoFitFont(pane)
        return pane.terminal.options.fontSize
      })
    },
    cols: () => pane.fitAddon.proposeDimensions()?.cols ?? 0
  }
}

// Whole-pixel cell widths, including uneven jumps (12 px → 7, 11 px → 6).
const CELLS = { 9: 5, 10: 6, 11: 6, 12: 7, 13: 8, 14: 8 }

describe('terminal auto-fit font size', () => {
  it('leaves narrow panes alone unless the setting is on', () => {
    try {
      for (const off of [DEFAULT_TERMINAL_AUTO_FIT, resolveTerminalAutoFitConfig({})]) {
        setTerminalAutoFitConfig(off)
        expect(fakePane(CELLS, 14).fits(450, 2)).toEqual([14, 14])
      }
      setTerminalAutoFitConfig(resolveTerminalAutoFitConfig({ terminalAutoFitFont: true }))
      expect(fakePane(CELLS, 14).fits(450, 1)).toEqual([9])
    } finally {
      setTerminalAutoFitConfig({ enabled: true, minColumns: 80, minFontSize: 9 })
    }
  })

  it('settles at a fixed width instead of flipping between two sizes', () => {
    // 540 px at 12 px shows 77 columns, at 11 px 90; a proportional estimate flipped 12 ↔ 11.
    const narrow = fakePane(CELLS, 12)
    expect(narrow.fits(540)).toEqual([11, 11, 11, 11])
    expect(narrow.cols()).toBeGreaterThanOrEqual(80)
    // 629 px: 13 px → 78 columns, 12 px → 89; a proportional estimate flipped 13 ↔ 12.
    const wider = fakePane(CELLS, 14)
    expect(wider.fits(629)).toEqual([12, 12, 12, 12])
    for (let width = 400; width <= 1400; width += 3) {
      const sizes = fakePane(CELLS, 14).fits(width, 6)
      expect(new Set(sizes.slice(1)).size).toBe(1)
    }
  })

  it('grows back to the largest size that really fits when the pane widens', () => {
    const terminal = fakePane(CELLS, 14)
    expect(terminal.fits(450, 1)).toEqual([9])
    expect(terminal.fits(600, 2)).toEqual([12, 12])
    expect(terminal.fits(1200, 2)).toEqual([14, 14])
  })

  it('keeps a new user size equal to the fitted one as the base', () => {
    // Base 10 fitted down to 9, then the user sets 9; widening must stay at 9.
    const terminal = fakePane(CELLS, 10)
    expect(terminal.fits(420, 1)).toEqual([9])
    terminal.setUserSize(9)
    expect(terminal.fits(1200, 2)).toEqual([9, 9])
  })

  it('leaves a zoomed pane at the size the user picked', () => {
    const terminal = fakePane(CELLS, 14)
    expect(terminal.fits(450, 1)).toEqual([9])
    setTerminalAutoFitPaused(terminal.pane.terminal, true)
    terminal.setUserSize(10)
    expect(terminal.fits(450, 2)).toEqual([10, 10])
  })

  it('tries whole sizes below a fractional user size', () => {
    // 600 px: 13.5 px shows 75 columns, 13 and 12.5 px show 85; 13 is the largest that fits.
    expect(fakePane({ 13.5: 8, 13: 7, 12.5: 7, 12: 7, 9: 5 }, 13.5).fits(600, 2)).toEqual([13, 13])
  })

  it('tries larger sizes again when the font changes at the same width', () => {
    const cells: Record<number, number> = { ...CELLS }
    const terminal = fakePane(cells, 14)
    expect(terminal.fits(450, 1)).toEqual([9])
    // A narrower font family: every size now shows 90 columns at 450 px.
    for (const size of Object.keys(cells)) {
      cells[Number(size)] = 5
    }
    terminal.pane.terminal.options.fontFamily = 'B'
    expect(terminal.fits(450, 2)).toEqual([14, 14])
  })

  it('follows changed limits at the same width and shrinks to the largest size that fits', () => {
    try {
      // Fitted to 80 columns at 540 px (11 px), then a target of 70 allows 12 px again.
      const lowered = fakePane(CELLS, 12)
      expect(lowered.fits(540, 1)).toEqual([11])
      setTerminalAutoFitConfig({ enabled: true, minColumns: 70, minFontSize: 9 })
      expect(lowered.fits(540, 2)).toEqual([12, 12])
      setTerminalAutoFitConfig({ enabled: true, minColumns: 80, minFontSize: 9 })
      // 12, 11 and 10 px cells of 8, 6 and 6 px: 11 px is the largest that fits, not the guessed 10.
      expect(fakePane({ 9: 5, 10: 6, 11: 6, 12: 8 }, 12).fits(540, 2)).toEqual([11, 11])
      // A minimum raised above the size in use lifts it, even short of columns.
      const raised = fakePane(CELLS, 14)
      expect(raised.fits(450, 1)).toEqual([9])
      setTerminalAutoFitConfig({ enabled: true, minColumns: 80, minFontSize: 11 })
      expect(raised.fits(450, 2)).toEqual([11, 11])
    } finally {
      setTerminalAutoFitConfig({ enabled: true, minColumns: 80, minFontSize: 9 })
    }
  })
})
