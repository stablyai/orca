import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { collectNormalBufferOscLinkRanges } from '../../emulation/headless-osc-link-ranges'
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
}
