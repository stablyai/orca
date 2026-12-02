import type { IBufferRange } from '@xterm/xterm'
import type { TerminalMathMatch, TerminalMathSpan } from './terminal-math-detector'

export type CellSize = { width: number; height: number }
export type MathBox = {
  top: number
  bottom: number
  left: number
  right: number
  contentEndCol: number
}
export type MathPlacement = {
  tex: string
  displayMode: boolean
  leftAligned: boolean
  borrowed: boolean
  spans: TerminalMathSpan[]
  box: MathBox
}

function displayBoxForMatch(match: TerminalMathMatch): MathBox {
  let minStart = Infinity
  let maxEnd = 0
  let contentStart = 0
  let contentEnd = Infinity
  let cleanBox = true
  for (const span of match.spans) {
    if (span.startCol < span.endCol) {
      minStart = Math.min(minStart, span.startCol)
      maxEnd = Math.max(maxEnd, span.endCol)
    }
    contentStart = Math.max(contentStart, span.contentStartCol)
    contentEnd = Math.min(contentEnd, span.contentEndCol)
    cleanBox &&= span.frame === 'box' && !span.isWrapped
  }
  return {
    top: match.borrowedRows?.top ?? match.spans[0].bufferRow,
    bottom: match.borrowedRows?.bottom ?? match.spans.at(-1)!.bufferRow + 1,
    left: cleanBox ? contentStart : Math.max(minStart, contentStart),
    right: cleanBox ? contentEnd : Math.min(maxEnd, contentEnd),
    contentEndCol: contentEnd
  }
}

export function placeTerminalMath(
  match: TerminalMathMatch,
  selection: IBufferRange | undefined,
  columnSelection: boolean
): MathPlacement | undefined {
  if (
    match.spans.length > 1 &&
    (!match.displayMode ||
      (match.spans.some(({ isWrapped }) => isWrapped) &&
        match.spans.some(({ frame }) => frame !== undefined)))
  ) {
    // Inline TeX and fragmented TUI frames need their original physical rows.
    return
  }
  const first = match.spans[0]
  const box = match.displayMode ? displayBoxForMatch(match) : spanBox(first)
  if (box.left >= box.right) {
    return
  }
  if (
    selection &&
    (selectionIntersects(selection, columnSelection, box) ||
      match.spans.some((span) => selectionIntersects(selection, columnSelection, spanBox(span))))
  ) {
    return
  }
  return {
    tex: match.tex,
    displayMode: match.displayMode,
    leftAligned: !match.displayMode && !first.hasTrailingText,
    borrowed: match.borrowedRows !== undefined,
    spans: match.spans,
    box
  }
}

export function selectionIntersects(
  selection: IBufferRange,
  columnSelection: boolean,
  box: Omit<MathBox, 'contentEndCol'>
): boolean {
  const { start, end } = selection
  if (box.left >= box.right || box.bottom <= start.y || box.top > end.y) {
    return false
  }
  if (columnSelection || start.y === end.y) {
    const left = Math.min(start.x, end.x)
    const right = Math.max(start.x, end.x)
    return left < right && box.right > left && box.left < right
  }
  return (box.bottom - 1 > start.y || box.right > start.x) && (box.top < end.y || box.left < end.x)
}

export function spanBox({ bufferRow, startCol, endCol, contentEndCol }: TerminalMathSpan): MathBox {
  return { top: bufferRow, bottom: bufferRow + 1, left: startCol, right: endCol, contentEndCol }
}
