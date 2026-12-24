import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { collectNormalBufferOscLinkRanges } from '../../emulation/headless-osc-link-ranges'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../../shared/terminal/replay/terminal-scrollback-policy'

export type NormalBufferHead = {
  rowCount: number
  /** Consecutive runs of rows; each starts from the default style, so join them with a blank-screen seam. */
  ansiParts: string[]
  oscLinks: TerminalOscLinkRange[]
}

// The default restore depth fits in one turn, so only a raised scrollback setting splits.
const HEAD_ROWS_PER_TURN = DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT

export class DurableHistoryReplayEmulator extends HeadlessEmulator {
  /** Serialize older normal-buffer rows even while the alternate buffer is active. */
  async serializeNormalBufferHead(keepRows: number): Promise<NormalBufferHead> {
    const { normal } = this.terminal.buffer
    const rowCount = Math.max(0, normal.length - keepRows)
    const ansiParts: string[] = []
    let start = 0
    while (start < rowCount) {
      if (start > 0) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      let end = Math.min(rowCount, start + HEAD_ROWS_PER_TURN)
      // A part cannot start inside a wrapped line.
      while (end < rowCount && normal.getLine(end)?.isWrapped) {
        end += 1
      }
      ansiParts.push(
        this.serializer.serialize({
          range: { start, end: end - 1 },
          excludeAltBuffer: true,
          excludeModes: true
        })
      )
      start = end
    }
    return {
      rowCount,
      ansiParts,
      oscLinks: rowCount > 0 ? collectNormalBufferOscLinkRanges(this.terminal, rowCount) : []
    }
  }
}
