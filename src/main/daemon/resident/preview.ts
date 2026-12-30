import { buildFreshShellAfterHistorySequence } from '#shared/terminal/viewport/terminal-fresh-shell-viewport'
import type { Model } from './bridge'
import { readTerminalCursorLineContext } from '#shared/terminal/input/terminal-cursor-line-context'
import {
  readHeadlessTerminalRowBesidePane,
  readHeadlessTerminalRows,
  readHeadlessTerminalVisibleRange
} from '../emulation/headless-terminal-rows'
import { projectTerminalVisibleLines } from '../emulation/terminal-screen-projection'
let frame = new Uint32Array(16384)
class Cell {
  off = 0
  getWidth() {
    return frame[this.off] & 3
  }
  isDim() {
    return !!(frame[this.off] & 8)
  }
  isBold() {
    return !!(frame[this.off] & 4)
  }
  isInverse() {
    return !!(frame[this.off] & 16)
  }
  isFgDefault() {
    return !(frame[this.off] & 32)
  }
  isBgDefault() {
    return !(frame[this.off] & 64)
  }
  isUnderline() {
    return !!(frame[this.off] & 128)
  }
  isOverline() {
    return !!(frame[this.off] & 65536)
  }
  isStrikethrough() {
    return !!(frame[this.off] & 131072)
  }
  getChars() {
    const k = (frame[this.off] >>> 8) & 255
    if (k === 0) {
      return ''
    }
    const cp = frame[this.off + 1]
    if (k === 1) {
      return String.fromCodePoint(cp)
    }
    let s = ''
    for (let i = 0; i < k; i++) {
      s += String.fromCodePoint(frame[cp + i])
    }
    return s
  }
}
class Line {
  trimmed: number
  line?: string
  constructor(
    readonly start: number,
    readonly length: number,
    readonly isWrapped: boolean
  ) {
    this.trimmed = length
    while (this.trimmed > 0 && ((frame[start + 2 * (this.trimmed - 1)] >>> 8) & 255) === 0) {
      this.trimmed--
    }
  }
  getCell(x: number, cell = new Cell()) {
    if (x >= this.length || x < 0) {
      return undefined
    }
    cell.off = this.start + 2 * x
    return cell
  }
  translateToString(trimRight = false, from = 0, to = this.length) {
    if (this.line !== undefined && trimRight && from === 0 && to === this.length) {
      return this.line
    }
    const end = Math.min(to, trimRight ? this.trimmed : this.length)
    let s = ''
    const cell = new Cell()
    for (let i = from; i < end; i++) {
      cell.off = this.start + 2 * i
      if (cell.getWidth()) {
        s += cell.getChars() || ' '
      }
    }
    if (trimRight && from === 0 && to === this.length) {
      this.line = s
    }
    return s
  }
}
function gridView(b: Model, grid: Line[]) {
  const [x, y, , cols, rows, pending, alt] = b.stats()
  const type: 'alternate' | 'normal' = alt ? 'alternate' : 'normal'
  const active = {
    cursorX: x + pending,
    cursorY: y,
    baseY: 0,
    viewportY: 0,
    type,
    length: rows,
    getLine: (idx: number): Line | undefined => grid[idx],
    getNullCell: () => new Cell()
  }
  return {
    cols,
    rows,
    buffer: { active, normal: active },
    modes: { showCursor: b.visible, sendFocusMode: b.reportsFocus }
  }
}

// Row references are valid only for the synchronous read.
function withGrid<T>(
  b: Model,
  read: (terminal: ReturnType<typeof gridView>) => T,
  first?: (b: Model) => boolean
) {
  const [, , r, cols, rows, , alt] = b.stats()
  const size = cols * rows * 4 + rows + 2048
  if (frame.length < size) {
    frame = new Uint32Array(size)
  }
  let n = frame.length
  try {
    n = b.grid(frame)
    const grid = Array.from(
      { length: rows },
      (_, idx) => new Line(rows + 2 * idx * cols, cols, !!(frame[idx] & 2))
    )
    if (alt || b.limit === 0) {
      grid.push(grid[0])
    } else if (r === b.limit && first?.(b)) {
      grid.push(new Line(rows, cols, true))
    }
    return read(gridView(b, grid))
  } finally {
    frame.fill(0, 0, n)
  }
}
export function firstLineText(b: Model) {
  return withGrid(b, (t) => t.buffer.active.getLine(0)?.translateToString(true))
}
export function shellPosition(b: Model) {
  if (b.stats()[6]) {
    throw new Error('alternate buffer')
  }
  return withGrid(b, buildFreshShellAfterHistorySequence)
}
export function project(b: Model, first?: (b: Model) => boolean) {
  return withGrid(
    b,
    (terminal) => {
      const { rows, cols } = terminal
      const m = b.modes()
      const e: Parameters<typeof projectTerminalVisibleLines>[0] = {
        getBufferTailRows: (limit) => readHeadlessTerminalRows(terminal, limit),
        getVisibleBufferRange: () => readHeadlessTerminalVisibleRange(terminal),
        getCursorLineContext: (radius = rows, o) =>
          readTerminalCursorLineContext(terminal, radius, o),
        getVisibleRowBesidePane: (row, pane, text) =>
          readHeadlessTerminalRowBesidePane(terminal, row, pane, text),
        getVisibleRows: (o) => readHeadlessTerminalRows(terminal, undefined, o)
      }
      return {
        cols,
        rows,
        modes: m,
        cwd: b.oscText.cwd,
        lastTitle: b.oscText.lastTitle ?? undefined,
        visibleProjection: projectTerminalVisibleLines(e, { clipToGrid: true })
      }
    },
    first
  )
}
