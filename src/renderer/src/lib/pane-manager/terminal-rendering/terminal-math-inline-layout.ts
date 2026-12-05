import type { IBuffer, IBufferRange } from '@xterm/xterm'
import { detectTerminalMath } from './terminal-math-detector'
import { placeTerminalMath, selectionIntersects } from './terminal-math-overlay-layout'
import type { TerminalOverlayPlacement } from './terminal-math-painter'
import type {
  InlineMathRegion,
  TerminalMathMatch,
  TerminalMathViewport
} from './terminal-math-projection'
import { readInlineMathPlacement, type InlineMathColors } from './terminal-math-reflow-runs'

export type InlineMathBlock = {
  region: InlineMathRegion
  table: boolean
  matches: TerminalMathMatch[]
}

const MAX_PARAGRAPH_ROWS = 16
const TABLE_RAIL = /[│┃┆┇┊┋]/

function logicalParagraph(
  buffer: IBuffer,
  row: number,
  cols: number
): InlineMathRegion | undefined {
  let top = row
  let bottom = row + 1
  while (buffer.getLine(top)?.isWrapped) {
    if (top === 0 || bottom - top >= MAX_PARAGRAPH_ROWS) {
      return
    }
    top--
  }
  while (buffer.getLine(bottom)?.isWrapped) {
    if (bottom - top >= MAX_PARAGRAPH_ROWS) {
      return
    }
    bottom++
  }
  if (bottom - top > 1) {
    for (let i = top; i < bottom; i++) {
      if (TABLE_RAIL.test(buffer.getLine(i)?.translateToString(true) ?? '')) {
        return
      }
    }
  }
  return { top, bottom, left: 0, right: cols }
}

function isActiveCell(block: InlineMathRegion, viewport: TerminalMathViewport): boolean {
  const { cursorBufferRow, cursorCol } = viewport
  return (
    cursorBufferRow !== null &&
    cursorCol !== undefined &&
    cursorBufferRow >= block.top &&
    cursorBufferRow < block.bottom &&
    cursorCol >= block.left &&
    cursorCol < block.right
  )
}

function layoutInlineMath(
  buffer: IBuffer,
  matches: TerminalMathMatch[],
  viewport: TerminalMathViewport,
  selection: IBufferRange | undefined,
  columnSelection: boolean
): { blocks: InlineMathBlock[]; fallback: TerminalMathMatch[] } {
  const displayRows = new Set<number>()
  const candidates: InlineMathBlock[] = []
  const fallback: TerminalMathMatch[] = []
  const paragraphs = new Map<number, InlineMathRegion | undefined>()
  for (const match of matches) {
    if (match.displayMode) {
      const top = match.borrowedRows?.top ?? match.spans[0].bufferRow
      const bottom = match.borrowedRows?.bottom ?? match.spans.at(-1)!.bufferRow + 1
      for (let row = top; row < bottom; row++) {
        displayRows.add(row)
      }
      fallback.push(match)
    }
  }
  for (const match of matches) {
    if (match.displayMode) {
      continue
    }
    const row = match.spans[0].bufferRow
    const joined = match.tableCell ?? match.proseBlock
    if (!joined && !paragraphs.has(row)) {
      paragraphs.set(row, logicalParagraph(buffer, row, viewport.cols))
    }
    const region = joined ?? paragraphs.get(row)
    if (region) {
      candidates.push({ region, table: match.tableCell !== undefined, matches: [match] })
    } else {
      fallback.push(match)
    }
  }
  candidates.sort(
    (a, b) =>
      a.region.left - b.region.left ||
      a.region.right - b.region.right ||
      a.region.top - b.region.top
  )
  const merged: InlineMathBlock[] = []
  for (const block of candidates) {
    const previous = merged.at(-1)
    const region = block.region
    if (
      previous &&
      previous.table === block.table &&
      previous.region.left === region.left &&
      previous.region.right === region.right &&
      previous.region.bottom > region.top
    ) {
      previous.region = {
        ...previous.region,
        bottom: Math.max(previous.region.bottom, region.bottom)
      }
      previous.matches.push(...block.matches)
    } else {
      merged.push(block)
    }
  }
  const blocks: InlineMathBlock[] = []
  for (const block of merged) {
    let region = block.region
    if (selection && selectionIntersects(selection, columnSelection, region)) {
      continue
    }
    const rowCount = region.bottom - region.top
    const active = isActiveCell(region, viewport)
    const rowsDoNotIntersectDisplay = !Array.from(
      { length: rowCount },
      (_, i) => region.top + i
    ).some((row) => displayRows.has(row))
    if (!rowsDoNotIntersectDisplay || (active && rowCount > 1)) {
      fallback.push(...block.matches)
      continue
    }
    // Let xterm paint the cursor cell while completed output to its left reflows.
    if (active && viewport.cursorCol !== undefined) {
      region = { ...region, right: viewport.cursorCol }
    }
    if (region.left < region.right) {
      blocks.push({ ...block, region })
    }
  }
  return { blocks, fallback }
}

export function collectTerminalMathPlacements(
  buffer: IBuffer,
  viewport: TerminalMathViewport,
  colors: InlineMathColors,
  selection: IBufferRange | undefined,
  columnSelection: boolean
): TerminalOverlayPlacement[] {
  const matches = detectTerminalMath(buffer, viewport)
  if (!matches.length) {
    return []
  }
  const { blocks, fallback } = layoutInlineMath(
    buffer,
    matches,
    viewport,
    selection,
    columnSelection
  )
  const placements: TerminalOverlayPlacement[] = []
  for (const match of fallback) {
    const placement = placeTerminalMath(match, selection, columnSelection)
    if (placement) {
      placements.push(placement)
    }
  }
  for (const block of blocks) {
    const placement = readInlineMathPlacement(buffer, block, colors)
    if (placement) {
      placements.push(placement)
    }
  }
  return placements
}
