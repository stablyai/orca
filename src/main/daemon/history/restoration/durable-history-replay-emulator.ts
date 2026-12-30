import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { serializedRowBytes } from '../../emulation/reply-sized-snapshot'
import { collectNormalBufferOscLinkRanges } from '../../emulation/headless-osc-link-ranges'
import { NORMAL_BUFFER_SEAM } from './normal-buffer-seam'
import { isDeepHistory } from './terminal-history-depth'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'

// Such text is held, parsed, stored and sent as one string; ordinary 50,000 rows take 5-7 MB.
const DEEP_HISTORY_MAX_BYTES = 16 * 1024 * 1024
// Every step repeats a link that is still open, so few large ones.
const DEEP_ROWS_PER_STEP = 512

export type NormalBufferHead = {
  rowCount: number
  continuesWrappedLine: boolean
  ansi: string
  oscLinks: TerminalOscLinkRange[]
}

function readNormalScrollRegion(terminal: object): { top: number; bottom: number } {
  const { rows, _core: core } = terminal as {
    rows: number
    _core?: { buffers?: { normal?: { scrollTop?: number; scrollBottom?: number } } }
  }
  const { scrollTop: top = 0, scrollBottom: bottom = rows - 1 } = core?.buffers?.normal ?? {}
  return { top, bottom }
}

export class DurableHistoryReplayEmulator extends HeadlessEmulator {
  /** Drops the oldest rows beyond the default depth when dense colors would make their text too big. */
  async limitDeepHistory(replayedBytes: number): Promise<void> {
    const rows = this.terminal.buffer.normal.length - this.terminal.rows
    if (!isDeepHistory(rows) || replayedBytes * 2 <= DEEP_HISTORY_MAX_BYTES) {
      return
    }
    let fitting = 0
    let bytes = 0
    while (fitting < rows) {
      const next = Math.min(rows, fitting + DEEP_ROWS_PER_STEP)
      bytes += serializedRowBytes(this.terminal, this.serializer, rows - next, rows - fitting)
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (bytes > DEEP_HISTORY_MAX_BYTES) {
        this.terminal.options.scrollback = Math.max(
          DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
          fitting
        )
        return
      }
      fitting = next
    }
  }

  /** Puts `note` below everything shown. A program's scroll region stays set, with the cursor where it
   *  was; the rows then leave the screen first, because its redraws would overwrite them. */
  noteBelowShownRows(note: string): string {
    const { rows, cols, modes } = this.terminal
    const { baseY, cursorX, cursorY } = this.terminal.buffer.normal
    const shownOnScreen = this.countShownNormalBufferRows() - baseY
    const start = shownOnScreen > 0 ? `\x1b[${shownOnScreen};1H\r\n` : '\x1b[H'
    const { top, bottom } = readNormalScrollRegion(this.terminal)
    if (!modes.originMode && top === 0 && bottom === rows - 1) {
      return `${start}${note}\r\n`
    }
    const noteRow = Math.min(Math.max(0, shownOnScreen), rows - 1)
    const offScreen = `\x1b[${rows};1H${'\n'.repeat(noteRow + 1)}`
    const region = `\x1b[${top + 1};${bottom + 1}r${modes.originMode ? '\x1b[?6h' : ''}`
    const cursorRow = cursorY + 1 - (modes.originMode ? top : 0)
    const cursor = `\x1b[${cursorRow};${Math.min(cursorX + 1, cols)}H`
    return `\x1b[?6l\x1b[r${start}${note}${offScreen}${region}${cursor}`
  }

  /** Rows on screen stay; returns how many went. */
  dropOldestRows(count: number): number {
    const { normal } = this.terminal.buffer
    const before = normal.length
    this.terminal.options.scrollback = Math.max(0, before - this.terminal.rows - count)
    return before - normal.length
  }

  /** Serialize older normal-buffer rows even while the alternate buffer is active. */
  serializeNormalBufferHead(keepRows: number): NormalBufferHead {
    const normal = this.terminal.buffer.normal
    const rowCount = Math.max(0, normal.length - keepRows)
    if (rowCount === 0) {
      return { rowCount: 0, continuesWrappedLine: false, ansi: '', oscLinks: [] }
    }
    // Without live scrollback the seam is the top of the screen, so live replay needs a homed screen.
    const continuesWrappedLine =
      keepRows > this.terminal.rows && normal.getLine(rowCount)?.isWrapped === true
    return {
      rowCount,
      continuesWrappedLine,
      ansi: this.serializer.serialize({
        range: { start: 0, end: continuesWrappedLine ? rowCount : rowCount - 1 },
        excludeAltBuffer: true,
        excludeModes: true
      }),
      oscLinks: collectNormalBufferOscLinkRanges(this.terminal, rowCount)
    }
  }

  /** Without the blank rows below the last text; `screenStart` is the first row still on screen. */
  readNormalBufferRows(): { rows: string[]; screenStart: number } {
    const normal = this.terminal.buffer.normal
    const rows = Array.from(
      { length: normal.length },
      (_, row) => normal.getLine(row)?.translateToString(true) ?? ''
    )
    while (rows.at(-1) === '') {
      rows.pop()
    }
    return { rows, screenStart: Math.min(normal.baseY, rows.length) }
  }

  /** Counts blank rows with a background color, unlike the rows above. */
  countShownNormalBufferRows(): number {
    let count = this.terminal.buffer.normal.length
    const withText = this.readNormalBufferRows().rows.length
    while (count > withText && !this.hasPaintedBackground(count - 1)) {
      count--
    }
    return count
  }

  /** Serialize every normal-buffer row except those from `start` up to `end`. */
  serializeNormalBufferWithout(start: number, end: number): NormalBufferHead {
    const { rows } = this.readNormalBufferRows()
    const rowsWithText = rows.length
    if (end >= rowsWithText) {
      return this.serializeNormalBufferHead(this.terminal.buffer.normal.length - start)
    }
    const part = (first: number, last: number): string =>
      last < first
        ? ''
        : this.serializer.serialize({
            range: { start: first, end: last },
            excludeAltBuffer: true,
            excludeModes: true
          })
    const lastShownBefore = rows
      .slice(0, start)
      .findLastIndex((text, row) => text !== '' || this.hasPaintedBackground(row))
    // The serializer can leave out blank rows at the end of its range.
    const lineBreaks = '\r\n'.repeat(start - Math.max(lastShownBefore, 0))
    return {
      rowCount: start + rowsWithText - end,
      continuesWrappedLine: false,
      ansi: `${part(0, lastShownBefore)}${NORMAL_BUFFER_SEAM}${lineBreaks}${part(end, rowsWithText - 1)}`,
      oscLinks: collectNormalBufferOscLinkRanges(this.terminal, rowsWithText).flatMap((link) =>
        link.row < start
          ? [link]
          : link.row >= end
            ? [{ ...link, row: link.row - (end - start) }]
            : []
      )
    }
  }

  private hasPaintedBackground(row: number): boolean {
    const line = this.terminal.buffer.normal.getLine(row)
    return Array.from({ length: line?.length ?? 0 }, (_, column) => line?.getCell(column)).some(
      (cell) => cell !== undefined && (!cell.isBgDefault() || cell.isInverse() !== 0)
    )
  }
}
