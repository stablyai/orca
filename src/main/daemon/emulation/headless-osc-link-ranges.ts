import type { IBuffer, IBufferCell, IBufferLine, Terminal } from '@xterm/headless'
import type { TerminalOscLinkRange } from '../../../shared/terminal/links/terminal-osc-link-ranges'

type TerminalWithOscLinks = Terminal & {
  _core?: {
    _oscLinkService?: {
      getLinkData: (linkId: number) => { uri?: string } | undefined
      // An empty private registry rules out live links; fall back to scanning if xterm changes it.
      _dataByLinkId?: { size?: number }
    }
  }
}

type LineWithOscLinks = IBufferLine & {
  mayHaveExtendedAttrs?: () => boolean
  getExtended?: (col: number) => { urlId?: number }
}

type CellWithOscLink = {
  extended?: { urlId?: number }
  hasExtendedAttrs?: () => boolean
}

function hasNoRegisteredOscLinks(service: { _dataByLinkId?: { size?: number } }): boolean {
  return service._dataByLinkId?.size === 0
}

export function collectHeadlessOscLinkRanges(
  terminal: Terminal,
  scrollbackRows: number | undefined,
  restoredLinks: TerminalOscLinkRange[] = []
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
  return collectOscLinkRangesInRows(terminal, buffer, 0, Math.min(endRow, buffer.length), [])
}

function collectOscLinkRangesInRows(
  terminal: Terminal,
  buffer: IBuffer,
  startRow: number,
  endRow: number,
  restoredLinks: TerminalOscLinkRange[]
): TerminalOscLinkRange[] {
  // Headless xterm exposes OSC 8 metadata only through this private service.
  const service = (terminal as TerminalWithOscLinks)._core?._oscLinkService
  if (!service) {
    return []
  }
  const hasLiveLinks = !hasNoRegisteredOscLinks(service)
  if (!hasLiveLinks && restoredLinks.length === 0) {
    return []
  }
  const ranges: TerminalOscLinkRange[] = []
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
        const urlId = col < lineLength ? getOscLinkIdAtCell(line, col, scratchCell) : 0
        if (urlId === currentUrlId) {
          continue
        }
        if (currentUrlId && currentStart >= 0) {
          const uri = service.getLinkData(currentUrlId)?.uri
          if (uri) {
            ranges.push({ row: row - startRow, startCol: currentStart, endCol: col, uri })
          }
        }
        currentUrlId = urlId
        currentStart = urlId ? col : -1
      }
    }
  }
  for (const link of restoredLinks) {
    if (link.row < startRow || link.row >= endRow) {
      continue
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
  return restoredLinks.length === 0 ? ranges : dedupeOscLinkRanges(ranges)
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

function getOscLinkIdAtCell(line: LineWithOscLinks, col: number, scratchCell: IBufferCell): number {
  if (line.getExtended) {
    return line.getExtended(col).urlId ?? 0
  }
  const cell = line.getCell(col, scratchCell) as (IBufferCell & CellWithOscLink) | undefined
  return cell?.hasExtendedAttrs?.() && cell.extended?.urlId ? cell.extended.urlId : 0
}
