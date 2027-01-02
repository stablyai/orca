import type { IBuffer, IBufferCell, IBufferLine, Terminal } from '@xterm/headless'
import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'

type OscLinkService = {
  getLinkData: (linkId: number) => { uri?: string } | undefined
  // Some cells outlive their markers, so skip only if the terminal never registered a link.
  _nextId?: number
  _dataByLinkId?: { size: number }
}

type TerminalWithOscLinks = Terminal & {
  _core?: { _oscLinkService?: OscLinkService }
}

type LineWithOscLinks = IBufferLine & {
  mayHaveExtendedAttrs?: () => boolean
  getTrimmedLength?: () => number
  hasContent?: (col: number) => number
  getWidth?: (col: number) => number
  getExtended?: (col: number) => { urlId?: number; urlData?: { uri: string } }
}

type CellWithOscLink = {
  extended?: { urlId?: number }
  hasExtendedAttrs?: () => boolean
}

export type RestoredOscLinks = {
  buffer: IBuffer['type']
  fallbackRanges: TerminalOscLinkRange[]
  fallbackRows: Map<number, WeakRef<IBufferLine>>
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
  const fallbackRows = new Map<number, WeakRef<IBufferLine>>()
  for (const link of links) {
    if (link.row < 0 || link.row >= buffer.length) {
      continue
    }
    const line: LineWithOscLinks | undefined = buffer.getLine(link.row)
    if (line && !matchesReplayedLink(line, cols, link, service)) {
      fallbackRows.set(link.row, new WeakRef(line))
    }
  }
  // Keep overlapping legacy destinations in their original order on mobile.
  const fallbackRanges = fallbackRows.size ? links.filter((link) => fallbackRows.has(link.row)) : []
  return fallbackRanges.length ? { buffer: buffer.type, fallbackRows, fallbackRanges } : undefined
}

function matchesReplayedLink(
  line: LineWithOscLinks,
  cols: number,
  { startCol, endCol, uri }: TerminalOscLinkRange,
  service: OscLinkService | undefined
): boolean {
  if (
    !line.getExtended ||
    startCol < 0 ||
    endCol <= startCol ||
    endCol > Math.min(cols, line.length)
  ) {
    return false
  }
  let checkedId = 0
  for (let col = startCol; col < endCol; col++) {
    // Replay can drop or relink wide-character padding. Printed spaces count as content.
    if (line.hasContent?.(col) === 0) {
      continue
    }
    const attrs = line.getExtended(col)
    const id = attrs.urlId
    if (!id) {
      return false
    }
    if (id !== checkedId) {
      if ((service?.getLinkData(id)?.uri ?? attrs.urlData?.uri) !== uri) {
        return false
      }
      checkedId = id
    }
  }
  return true
}

export function collectHeadlessOscLinkRanges(
  terminal: Terminal,
  scrollbackRows: number | undefined,
  restoredLinks?: RestoredOscLinks,
  serializedAnsi?: string
): TerminalOscLinkRange[] {
  const buffer = terminal.buffer.active
  const startRow =
    scrollbackRows === undefined ? 0 : Math.max(0, buffer.length - terminal.rows - scrollbackRows)
  return collectOscLinkRangesInRows(
    terminal,
    buffer,
    startRow,
    buffer.length,
    restoredLinks?.buffer === buffer.type ? restoredLinks : undefined,
    serializedAnsi
  )
}

/** Read normal-buffer rows [0, endRow), even while the alternate buffer is active. */
export function collectNormalBufferOscLinkRanges(
  terminal: Terminal,
  endRow: number
): TerminalOscLinkRange[] {
  const buffer = terminal.buffer.normal
  return collectOscLinkRangesInRows(terminal, buffer, 0, Math.min(endRow, buffer.length))
}

export function collectOscLinkRangesInRows(
  terminal: Terminal,
  buffer: IBuffer,
  startRow: number,
  endRow: number,
  restoredLinks?: RestoredOscLinks,
  serializedAnsi?: string
): TerminalOscLinkRange[] {
  // Headless xterm exposes OSC 8 metadata only through this private service.
  const service = (terminal as TerminalWithOscLinks)._core?._oscLinkService
  if (!service) {
    return []
  }
  const liveRanges = mayHoldOscLinks(service, serializedAnsi)
    ? liveOscLinkRanges(terminal, service, buffer, startRow, endRow)
    : []
  if (!restoredLinks?.fallbackRanges.length) {
    return liveRanges
  }
  const restoredRanges = restoredOscLinkRanges(terminal, buffer, startRow, endRow, restoredLinks)
  return restoredRanges.length
    ? dedupeOscLinkRanges([...liveRanges, ...restoredRanges])
    : liveRanges
}

function mayHoldOscLinks(service: OscLinkService, serializedAnsi: string | undefined): boolean {
  return (
    service._dataByLinkId?.size !== 0 ||
    (service._nextId !== 1 && serializedAnsi?.includes('\x1b]8;') !== false)
  )
}

function liveOscLinkRanges(
  terminal: Terminal,
  service: OscLinkService,
  buffer: IBuffer,
  startRow: number,
  endRow: number
): TerminalOscLinkRange[] {
  const ranges: TerminalOscLinkRange[] = []
  // Reuse a cell to avoid allocating for every scrollback position.
  const scratchCell = buffer.getNullCell()
  for (let row = startRow; row < endRow; row += 1) {
    const line: LineWithOscLinks | undefined = buffer.getLine(row)
    if (!line || line.mayHaveExtendedAttrs?.() === false) {
      continue
    }
    const lineLength = linkableLineLength(line, terminal.cols)
    let currentUrlId = 0
    let currentStart = -1
    for (let col = 0; col <= lineLength; col += 1) {
      const urlId = col === lineLength ? 0 : oscLinkIdAt(line, col, scratchCell)
      if (urlId === currentUrlId) {
        continue
      }
      if (currentUrlId && currentStart >= 0) {
        // A marker can disappear before its cells. Only the surviving ID identifies their target.
        const uri =
          service.getLinkData(currentUrlId)?.uri ?? line.getExtended?.(currentStart).urlData?.uri
        if (uri) {
          ranges.push({ row: row - startRow, startCol: currentStart, endCol: col, uri })
        }
      }
      currentUrlId = urlId
      currentStart = urlId ? col : -1
    }
  }
  return ranges
}

function linkableLineLength(line: LineWithOscLinks, cols: number): number {
  // SerializeAddon replaces a wide glyph clipped by a resize with an unlinked blank.
  const clipped = line.length > cols && (line.getWidth?.(cols - 1) ?? 1) > 1
  // A final combining mark can have content but contribute zero to the trimmed width.
  return Math.min(
    clipped ? cols - 1 : cols,
    line.length,
    (line.getTrimmedLength?.() ?? line.length) + 1
  )
}

function oscLinkIdAt(line: LineWithOscLinks, col: number, scratchCell: IBufferCell): number {
  const urlId = line.getExtended
    ? (line.getExtended(col).urlId ?? 0)
    : readCellLinkId(line, col, scratchCell)
  // Empty padding can retain the old ID. Only a wide glyph's second column belongs to its link.
  const isStalePadding =
    urlId !== 0 &&
    line.hasContent?.(col) === 0 &&
    !(col > 0 && line.getWidth?.(col) === 0 && line.getWidth(col - 1) === 2)
  return isStalePadding ? 0 : urlId
}

function restoredOscLinkRanges(
  terminal: Terminal,
  buffer: IBuffer,
  startRow: number,
  endRow: number,
  { fallbackRanges, fallbackRows }: RestoredOscLinks
): TerminalOscLinkRange[] {
  const ranges: TerminalOscLinkRange[] = []
  for (const link of fallbackRanges) {
    if (link.row < startRow || link.row >= endRow) {
      continue
    }
    // A reset or another alternate screen can put an unrelated label at the same position.
    const line = buffer.getLine(link.row)
    if (!line || fallbackRows.get(link.row)?.deref() !== line) {
      continue
    }
    const startCol = Math.max(0, Math.min(terminal.cols, link.startCol))
    const endCol = Math.max(0, Math.min(terminal.cols, link.endCol))
    if (startCol < endCol) {
      ranges.push({ row: link.row - startRow, startCol, endCol, uri: link.uri })
    }
  }
  return ranges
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
