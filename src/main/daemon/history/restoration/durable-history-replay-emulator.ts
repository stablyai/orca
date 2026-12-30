import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { collectNormalBufferOscLinkRanges } from '../../emulation/headless-osc-link-ranges'
import { RESET_GRAPHIC_RENDITION } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'

export type NormalBufferHead = {
  rowCount: number
  continuesWrappedLine: boolean
  ansi: string
  oscLinks: TerminalOscLinkRange[]
}

export class DurableHistoryReplayEmulator extends HeadlessEmulator {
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

  /** Serialize every normal-buffer row except those from `start` up to `end`. */
  serializeNormalBufferWithout(start: number, end: number): NormalBufferHead {
    const rowsWithText = this.readNormalBufferRows().rows.length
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
    const before = part(0, start - 1)
    return {
      rowCount: start + rowsWithText - end,
      continuesWrappedLine: false,
      ansi: `${before}${before && `${RESET_GRAPHIC_RENDITION}\r\n`}${part(end, rowsWithText - 1)}`,
      oscLinks: collectNormalBufferOscLinkRanges(this.terminal, rowsWithText).flatMap((link) =>
        link.row < start
          ? [link]
          : link.row >= end
            ? [{ ...link, row: link.row - (end - start) }]
            : []
      )
    }
  }
}
