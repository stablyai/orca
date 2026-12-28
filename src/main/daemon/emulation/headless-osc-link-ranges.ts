import type { IBuffer, IBufferCell, IBufferLine, Terminal } from '@xterm/headless'
import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'

type OscLinkService = {
  getLinkData: (linkId: number) => { uri?: string } | undefined
  // An empty private registry rules out live links. Scan if xterm changes it.
  _dataByLinkId?: { size?: number }
}

type TerminalWithOscLinks = Terminal & {
  _core?: { _oscLinkService?: OscLinkService }
}

type LineWithOscLinks = IBufferLine & {
  mayHaveExtendedAttrs?: () => boolean
  getExtended?: (col: number) => { urlId?: number }
}

type CellWithOscLink = {
  extended?: { urlId?: number }
  hasExtendedAttrs?: () => boolean
}

export type RestoredOscLinks = {
  ranges: TerminalOscLinkRange[]
  verifiedRows: Uint8Array
}

export function restoreOscLinks(
  terminal: Terminal,
  links: TerminalOscLinkRange[] | undefined
): RestoredOscLinks | undefined {
  if (!links?.length) {
    return undefined
  }
  const service = (terminal as TerminalWithOscLinks)._core?._oscLinkService
  const buffer = terminal.buffer.active
  const cols = terminal.cols
  const verifiedRows = new Uint8Array(buffer.length).fill(1)
  for (const link of links) {
    if (!verifiedRows[link.row]) {
      continue
    }
    const id = matchingLinkId(buffer, cols, link)
    if (!id || service?.getLinkData(id)?.uri !== link.uri) {
      // Dropping an earlier match can expose an overlapping legacy destination on mobile.
      verifiedRows[link.row] = 0
    }
  }
  return { ranges: links.slice(), verifiedRows }
}

function matchingLinkId(
  buffer: IBuffer,
  cols: number,
  { row, startCol, endCol }: TerminalOscLinkRange
): number {
  if (startCol < 0 || endCol <= startCol) {
    return 0
  }
  const line: LineWithOscLinks | undefined = buffer.getLine(row)
  if (!line?.getExtended) {
    return 0
  }
  const width = Math.min(cols, line.length)
  if (endCol > width) {
    return 0
  }
  const id = line.getExtended(startCol).urlId
  if (!id || (startCol > 0 && line.getExtended(startCol - 1).urlId === id)) {
    return 0
  }
  for (let col = startCol + 1; col < endCol; col++) {
    if (line.getExtended(col).urlId !== id) {
      return 0
    }
  }
  return endCol < width && line.getExtended(endCol).urlId === id ? 0 : id
}

export function collectHeadlessOscLinkRanges(
  terminal: Terminal,
  scrollbackRows: number | undefined,
  restoredLinks?: RestoredOscLinks
): TerminalOscLinkRange[] {
  const buffer = terminal.buffer.active
  const startRow =
    scrollbackRows === undefined ? 0 : Math.max(0, buffer.length - terminal.rows - scrollbackRows)
  return collectOscLinkRangesInRows(terminal, buffer, startRow, buffer.length, restoredLinks)
}

/** Read normal-buffer rows [0, endRow), even while the alternate buffer is active. */
export function collectNormalBufferOscLinkRanges(
  terminal: Terminal,
  endRow: number
): TerminalOscLinkRange[] {
  const buffer = terminal.buffer.normal
  return collectOscLinkRangesInRows(terminal, buffer, 0, Math.min(endRow, buffer.length))
}

function collectOscLinkRangesInRows(
  terminal: Terminal,
  buffer: IBuffer,
  startRow: number,
  endRow: number,
  restoredLinks?: RestoredOscLinks
): TerminalOscLinkRange[] {
  // Headless xterm exposes OSC 8 metadata only through this private service.
  const service = (terminal as TerminalWithOscLinks)._core?._oscLinkService
  if (!service) {
    return []
  }
  const hasLiveLinks = service._dataByLinkId?.size !== 0
  if (!hasLiveLinks && !restoredLinks) {
    return []
  }
  const ranges: TerminalOscLinkRange[] = []
  let orphanRows: Set<number> | undefined
  if (hasLiveLinks) {
    // Reuse a cell to avoid allocating for every scrollback position.
    const scratchCell = buffer.getNullCell()
    for (let row = startRow; row < endRow; row += 1) {
      const line: LineWithOscLinks | undefined = buffer.getLine(row)
      if (!line || line.mayHaveExtendedAttrs?.() === false) {
        continue
      }
      const lineLength = Math.min(terminal.cols, line.length)
      let currentUrlId = 0
      let currentStart = -1
      for (let col = 0; col <= lineLength; col += 1) {
        const urlId =
          col === lineLength
            ? 0
            : line.getExtended
              ? (line.getExtended(col).urlId ?? 0)
              : readCellLinkId(line, col, scratchCell)
        if (urlId === currentUrlId) {
          continue
        }
        if (currentUrlId && currentStart >= 0) {
          const uri = service.getLinkData(currentUrlId)?.uri
          if (uri) {
            ranges.push({ row: row - startRow, startCol: currentStart, endCol: col, uri })
          } else if (restoredLinks) {
            orphanRows ??= new Set()
            orphanRows.add(row)
          }
        }
        currentUrlId = urlId
        currentStart = urlId ? col : -1
      }
    }
  }
  if (!restoredLinks) {
    return ranges
  }
  const liveCount = ranges.length
  for (const link of restoredLinks.ranges) {
    if (link.row < startRow || link.row >= endRow) {
      continue
    }
    if (restoredLinks.verifiedRows[link.row]) {
      if (hasLiveLinks && !orphanRows?.has(link.row)) {
        continue
      }
      if (!hasOrphanCell(buffer, link, service)) {
        continue
      }
    }
    const startCol = Math.max(0, Math.min(terminal.cols, link.startCol))
    const endCol = Math.max(0, Math.min(terminal.cols, link.endCol))
    if (startCol >= endCol) {
      continue
    }
    ranges.push({
      row: link.row - startRow,
      startCol,
      endCol,
      uri: link.uri
    })
  }
  return ranges.length === liveCount ? ranges : dedupeOscLinkRanges(ranges)
}

// A row marker can disappear before its cells. Mobile checks the whole label for later changes.
function hasOrphanCell(
  buffer: IBuffer,
  { row, startCol, endCol }: TerminalOscLinkRange,
  service: OscLinkService
): boolean {
  const line: LineWithOscLinks | undefined = buffer.getLine(row)
  if (!line?.getExtended || line.mayHaveExtendedAttrs?.() === false) {
    return false
  }
  for (let col = startCol; col < endCol; col++) {
    const id = line.getExtended(col).urlId
    if (id && !service.getLinkData(id)) {
      return true
    }
  }
  return false
}

function dedupeOscLinkRanges(ranges: TerminalOscLinkRange[]): TerminalOscLinkRange[] {
  const seen = new Set<string>()
  return ranges.filter((range) => {
    const key = `${range.row}:${range.startCol}:${range.endCol}:${range.uri}`
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function readCellLinkId(line: IBufferLine, col: number, scratchCell: IBufferCell): number {
  const cell = line.getCell(col, scratchCell) as (IBufferCell & CellWithOscLink) | undefined
  return cell?.hasExtendedAttrs?.() && cell.extended?.urlId ? cell.extended.urlId : 0
}
