import { describe, expect, it } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type {
  TerminalDocumentCell,
  TerminalDocumentLine,
  TerminalDocumentTerminal
} from '../document-terminal-shape'
import { applyXtermSelection, selRange } from './selection-range'

const noop = () => {}

function makeLine(cells: Array<{ chars: string; width: number }>): TerminalDocumentLine {
  const expanded: Array<TerminalDocumentCell | undefined> = []
  for (const c of cells) {
    expanded.push({ getChars: () => c.chars, getWidth: () => c.width })
    for (let i = 1; i < c.width; i++) {
      expanded.push({ getChars: () => '', getWidth: () => 0 })
    }
  }
  return {
    length: expanded.length,
    getCell: (col: number) => expanded[col],
    translateToString: () => cells.map((c) => c.chars || ' ').join('')
  }
}

function makeScope(line: TerminalDocumentLine, cols = 20) {
  const selections: Array<{ col: number; row: number; length: number }> = []
  const term: TerminalDocumentTerminal = {
    cols,
    rows: 10,
    modes: {},
    options: {
      theme: {},
      minimumContrastRatio: 1,
      fontSize: 12,
      fontFamily: 'monospace',
      fontWeight: '400',
      fontWeightBold: '700',
      lineHeight: 1.2,
      scrollback: 100
    },
    unicode: { register: noop, versions: ['11'], activeVersion: '11' },
    buffer: {
      active: {
        length: 1,
        viewportY: 0,
        baseY: 0,
        cursorY: 0,
        type: 'normal',
        getLine: (row: number) => (row === 0 ? line : undefined)
      }
    },
    write: noop,
    open: noop,
    scrollToLine: noop,
    clear: noop,
    reset: noop,
    selectAll: noop,
    select: (col: number, row: number, length: number) => {
      selections.push({ col, row, length })
    },
    clearSelection: noop,
    attachCustomKeyEventHandler: noop,
    onData: () => ({}),
    resize: noop,
    refresh: noop,
    dispose: noop,
    loadAddon: noop,
    scrollToBottom: noop,
    scrollLines: noop
  }
  const scope = createTerminalDocumentScope()
  scope.term = term
  return { scope, selections }
}

describe('selRange grapheme expansion', () => {
  // xterm stores regional-indicator flag emoji 🇯🇵 as two separate width-1 cells: '🇯' (col 1) and '🇵' (col 2).
  const flagLine = makeLine([
    { chars: 'A', width: 1 },
    { chars: '🇯', width: 1 },
    { chars: '🇵', width: 1 },
    { chars: 'B', width: 1 },
    { chars: ' ', width: 1 },
    { chars: '你', width: 2 },
    { chars: '好', width: 2 }
  ])

  it('expands a selection on the first half of a flag emoji to cover the whole flag', () => {
    const { scope, selections } = makeScope(flagLine)
    scope.sel = { anchor: { col: 1, row: 0 }, focus: { col: 1, row: 0 }, activeHandle: 'end' }

    expect(selRange(scope)).toEqual({
      start: { col: 1, row: 0 },
      end: { col: 2, row: 0 }
    })

    applyXtermSelection(scope)
    expect(selections.at(-1)).toEqual({ col: 1, row: 0, length: 2 })
  })

  it('expands a selection on the second half of a flag emoji to cover the whole flag', () => {
    const { scope, selections } = makeScope(flagLine)
    scope.sel = { anchor: { col: 2, row: 0 }, focus: { col: 2, row: 0 }, activeHandle: 'start' }

    expect(selRange(scope)).toEqual({
      start: { col: 1, row: 0 },
      end: { col: 2, row: 0 }
    })

    applyXtermSelection(scope)
    expect(selections.at(-1)).toEqual({ col: 1, row: 0, length: 2 })
  })

  it('expands partial flag boundaries when dragging from adjacent text', () => {
    const { scope } = makeScope(flagLine)
    scope.sel = { anchor: { col: 0, row: 0 }, focus: { col: 1, row: 0 }, activeHandle: 'end' }
    expect(selRange(scope)).toEqual({
      start: { col: 0, row: 0 },
      end: { col: 2, row: 0 }
    })

    scope.sel = { anchor: { col: 2, row: 0 }, focus: { col: 3, row: 0 }, activeHandle: 'start' }
    expect(selRange(scope)).toEqual({
      start: { col: 1, row: 0 },
      end: { col: 3, row: 0 }
    })
  })

  it('still expands width-2 CJK cells when either half is selected', () => {
    const { scope } = makeScope(flagLine)
    scope.sel = { anchor: { col: 6, row: 0 }, focus: { col: 7, row: 0 }, activeHandle: 'end' }
    expect(selRange(scope)).toEqual({
      start: { col: 5, row: 0 },
      end: { col: 8, row: 0 }
    })
  })
})
