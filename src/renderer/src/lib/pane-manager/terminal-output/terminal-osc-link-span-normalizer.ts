import type { IDisposable, IMarker } from '@xterm/xterm'
import {
  startsWithHttpScheme,
  oscLinkUrlLabelLength
} from '../../../../../shared/terminal/links/terminal-osc-link-url-label'

// Bounds marker bookkeeping when one write (e.g. a scrollback replay) opens very many links.
const MAX_PENDING_LINKS = 2000
const OSC_8 = 8
const FG_UNDERLINE = 0x10000000

type CellExtended = { urlId: number; underlineStyle: number; ext: number; clone(): CellExtended }
type BufferCell = {
  fg: number
  getWidth(): number
  getChars(): string
  hasExtendedAttrs(): number | boolean
  extended: CellExtended
}
type MutableBufferLine = {
  readonly isWrapped: boolean
  readonly length: number
  getCell(x: number): BufferCell | undefined
  loadCell(x: number, cell: BufferCell): BufferCell
  setCell(x: number, cell: BufferCell): void
}
type NormalizerBuffer = {
  readonly type: string
  readonly cursorX: number
  readonly viewportY: number
  readonly length: number
  getLine(y: number): unknown
}
export type OscLinkSpanNormalizerTerminal = {
  readonly rows: number
  readonly buffer: { readonly active: NormalizerBuffer }
  readonly parser: {
    registerOscHandler(ident: number, callback: (data: string) => boolean): IDisposable
  }
  onWriteParsed(listener: () => void): IDisposable
  registerMarker(cursorYOffset?: number): IMarker | undefined
  refresh?(start: number, end: number): void
}

type PendingLink = { uri: string; marker: IMarker; x: number; bufferType: string }
type SpanCell = { y: number; x: number; index: number }
type Span = { urlId: number; underline: number | null; label: string; cells: SpanCell[] }
/** URIs of the OSC 8 links that start at a buffer position, keyed by `line:column`. */
type LinkStarts = Map<string, Set<string>>
const startKey = (y: number, x: number): string => `${y}:${x}`
type RowRange = { start: number; end: number }

// xterm's public typings omit cell mutation and hyperlink ids; check the runtime shape first.
function asMutableLine(line: unknown): MutableBufferLine | null {
  if (
    typeof line === 'object' &&
    line !== null &&
    'getCell' in line &&
    typeof line.getCell === 'function' &&
    'loadCell' in line &&
    typeof line.loadCell === 'function' &&
    'setCell' in line &&
    typeof line.setCell === 'function'
  ) {
    return line as MutableBufferLine
  }
  return null
}

function cellUrlId(cell: BufferCell): number {
  return cell.hasExtendedAttrs() && typeof cell.extended?.urlId === 'number'
    ? cell.extended.urlId
    : 0
}

/**
 * The cell's SGR underline (style and color) as one comparable value, or null when it has none.
 * xterm reports every hyperlinked cell as dashed-underlined, so read the stored attrs without the link.
 */
function sgrUnderline(cell: BufferCell): number | null {
  if (!(cell.fg & FG_UNDERLINE)) {
    return null
  }
  if (!cell.hasExtendedAttrs()) {
    return 0
  }
  const extended = cell.extended.clone()
  extended.urlId = 0
  return extended.ext
}

/**
 * Cells of the span that sit after the URL its label starts with, when that URL is the link's own
 * target. Only the link opened where the span starts counts, so another link with the same URL
 * elsewhere in the same write or replay cannot trim a link whose label differs from its target.
 */
function trailingSpanCells(span: Span, starts: LinkStarts): SpanCell[] {
  const first = span.cells[0]
  const uris = first && starts.get(startKey(first.y, first.x))
  if (!uris || !startsWithHttpScheme(span.label)) {
    return []
  }
  for (const uri of uris) {
    const keep = oscLinkUrlLabelLength(span.label, uri)
    if (keep !== null) {
      return span.cells.filter((cell) => cell.index >= keep)
    }
  }
  return []
}

/**
 * Some programs wrap prose after a URL (e.g. "url) は") into the URL's own OSC 8 hyperlink, so xterm
 * underlines and links text that plain-text detection would end at the URL. Unlink those trailing cells.
 */
export function installTerminalOscLinkSpanNormalizer(
  terminal: OscLinkSpanNormalizerTerminal
): IDisposable {
  if (
    typeof terminal.onWriteParsed !== 'function' ||
    typeof terminal.parser?.registerOscHandler !== 'function'
  ) {
    return { dispose: () => undefined }
  }
  let pending: PendingLink[] = []
  let linkOpen = false

  const oscDisposable = terminal.parser.registerOscHandler(OSC_8, (data) => {
    const uri = data.slice(data.indexOf(';') + 1)
    linkOpen = startsWithHttpScheme(uri)
    const marker = linkOpen ? terminal.registerMarker(0) : undefined
    if (marker) {
      const buffer = terminal.buffer.active
      pending.push({
        uri,
        marker,
        x: buffer.cursorX,
        bufferType: buffer.type
      })
      if (pending.length > MAX_PENDING_LINKS) {
        pending.shift()!.marker.dispose()
      }
    }
    // Let xterm's own handler create the hyperlink.
    return false
  })

  const normalize = (): void => {
    if (pending.length === 0) {
      return
    }
    const buffer = terminal.buffer.active
    const starts: LinkStarts = new Map()
    const rows: number[] = []
    for (const link of pending) {
      if (link.bufferType !== buffer.type || link.marker.line < 0) {
        continue
      }
      rows.push(link.marker.line)
      // At the right margin the cursor waits (cursorX === cols) and the label starts on the next row.
      const cols = asMutableLine(buffer.getLine(link.marker.line))?.length ?? 0
      const wrapped = cols > 0 && link.x >= cols
      const key = wrapped ? startKey(link.marker.line + 1, 0) : startKey(link.marker.line, link.x)
      const uris = starts.get(key) ?? new Set<string>()
      uris.add(link.uri)
      starts.set(key, uris)
    }
    // An unterminated link continues in a later write; rescan its row once its label is complete.
    const stillOpen = linkOpen ? pending.at(-1) : undefined
    for (const link of pending) {
      if (link !== stillOpen) {
        link.marker.dispose()
      }
    }
    pending = stillOpen ? [stillOpen] : []

    const changed = normalizeLogicalLines(buffer, rows, starts)
    if (changed && typeof terminal.refresh === 'function') {
      const top = Math.max(0, changed.start - buffer.viewportY)
      const bottom = Math.min(terminal.rows - 1, changed.end - buffer.viewportY)
      if (top <= bottom) {
        terminal.refresh(top, bottom)
      }
    }
  }

  const writeParsedDisposable = terminal.onWriteParsed(normalize)
  return {
    dispose: () => {
      writeParsedDisposable.dispose()
      oscDisposable.dispose()
      pending.forEach((link) => link.marker.dispose())
      pending = []
    }
  }
}

/** Normalizes each whole (soft-wrapped) logical line containing one of `rows`; returns changed rows. */
function normalizeLogicalLines(
  buffer: NormalizerBuffer,
  rows: number[],
  starts: LinkStarts
): RowRange | null {
  const changed = { start: Infinity, end: -1 }
  let scannedEnd = -1
  for (const row of [...rows].sort((a, b) => a - b)) {
    if (row <= scannedEnd || row >= buffer.length) {
      continue
    }
    let start = row
    let end = row
    while (start > 0 && asMutableLine(buffer.getLine(start))?.isWrapped) {
      start--
    }
    while (end + 1 < buffer.length && asMutableLine(buffer.getLine(end + 1))?.isWrapped) {
      end++
    }
    normalizeRows(buffer, start, end, starts, changed)
    scannedEnd = end
  }
  return changed.end < 0 ? null : changed
}

function normalizeRows(
  buffer: NormalizerBuffer,
  start: number,
  end: number,
  starts: LinkStarts,
  changed: RowRange
): void {
  let workCell: BufferCell | undefined
  let span: Span | null = null
  const unlinkTrailingCells = (done: Span | null): void => {
    if (!done) {
      return
    }
    for (const { y, x } of trailingSpanCells(done, starts)) {
      const line = asMutableLine(buffer.getLine(y))
      const cell = line?.getCell(x)
      if (!line || !cell) {
        continue
      }
      // Restored output carries the link's own underline as SGR 4 (the serializer bakes it in), so
      // drop an underline identical to the URL's; one that differs was asked for by the program.
      const linkUnderline = done.underline !== null && sgrUnderline(cell) === done.underline
      // getCell copies the cell but shares its extended attrs, so clone before unlinking.
      const extended = cell.extended.clone()
      extended.urlId = 0
      if (linkUnderline) {
        cell.fg &= ~FG_UNDERLINE
        extended.underlineStyle = 0
      }
      cell.extended = extended
      line.setCell(x, cell)
      changed.start = Math.min(changed.start, y)
      changed.end = Math.max(changed.end, y)
    }
  }

  for (let y = start; y <= end; y++) {
    const line = asMutableLine(buffer.getLine(y))
    if (!line) {
      continue
    }
    for (let x = 0; x < line.length; x++) {
      workCell = workCell ? line.loadCell(x, workCell) : line.getCell(x)
      if (!workCell) {
        break
      }
      const urlId = cellUrlId(workCell)
      if (span && span.urlId !== urlId) {
        unlinkTrailingCells(span)
        span = null
      }
      if (urlId === 0) {
        continue
      }
      if (!span) {
        span = { urlId, underline: sgrUnderline(workCell), label: '', cells: [] }
      }
      // Width-0 cells are wide-character spacers; they share the preceding character's index.
      if (workCell.getWidth() === 0) {
        span.cells.push({ y, x, index: span.cells.at(-1)?.index ?? span.label.length })
        continue
      }
      span.cells.push({ y, x, index: span.label.length })
      span.label += workCell.getChars() || ' '
    }
  }
  unlinkTrailingCells(span)
}
