import { isDeepStrictEqual } from 'node:util'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { collectNormalBufferOscLinkRanges } from '../../emulation/headless-osc-link-ranges'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'

export type NormalBufferHead = {
  rowCount: number
  ansi: string
  oscLinks: TerminalOscLinkRange[]
}

export class DurableHistoryReplayEmulator extends HeadlessEmulator {
  captureLiveComparison(
    snapshot: TerminalSnapshot,
    scrollbackRows: number,
    lastBatchSeq: number,
    recoveredCwd: string
  ): (live: TerminalSnapshot | null) => boolean {
    // getSnapshot trims the ANSI but still counts every row in the source buffer.
    const prefix =
      snapshot.scrollbackLines <= scrollbackRows
        ? snapshot
        : { ...this.getSnapshot({ scrollbackRows }), scrollbackLines: scrollbackRows }
    // Repeated rows can hide newer output beyond the live scrollback window.
    return (live) =>
      live?.pendingOutputSeqIfEmpty === lastBatchSeq &&
      replayedPrefixMatchesLive(prefix, live, recoveredCwd)
  }

  /** Serialize older normal-buffer rows even while the alternate buffer is active. */
  serializeNormalBufferHead(keepRows: number): NormalBufferHead {
    const rowCount = Math.max(0, this.terminal.buffer.normal.length - keepRows)
    if (rowCount === 0) {
      return { rowCount: 0, ansi: '', oscLinks: [] }
    }
    return {
      rowCount,
      ansi: this.serializer.serialize({
        range: { start: 0, end: rowCount - 1 },
        excludeAltBuffer: true,
        excludeModes: true
      }),
      oscLinks: collectNormalBufferOscLinkRanges(this.terminal, rowCount)
    }
  }
}

function replayedPrefixMatchesLive(
  prefix: TerminalSnapshot,
  live: TerminalSnapshot,
  recoveredCwd: string
): boolean {
  return (
    live.cols === prefix.cols &&
    live.rows === prefix.rows &&
    live.scrollbackLines === prefix.scrollbackLines &&
    live.snapshotAnsi === prefix.snapshotAnsi &&
    live.scrollbackAnsi === prefix.scrollbackAnsi &&
    live.rehydrateSequences === prefix.rehydrateSequences &&
    live.frameRestoreAnsi === prefix.frameRestoreAnsi &&
    live.pendingEscapeTailAnsi === prefix.pendingEscapeTailAnsi &&
    live.lastTitle === prefix.lastTitle &&
    (live.cwd === prefix.cwd || (prefix.cwd === null && live.cwd === recoveredCwd)) &&
    isDeepStrictEqual(live.modes, prefix.modes) &&
    isDeepStrictEqual(live.oscLinks, prefix.oscLinks)
  )
}
