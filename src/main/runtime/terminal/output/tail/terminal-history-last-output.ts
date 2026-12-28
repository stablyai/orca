import { getDaemonHistoryDir } from '../../../../daemon/launch/daemon-launch-paths'
import { HistoryReader } from '../../../../daemon/history/restoration/history-reader'
import {
  buildRestoredTerminalTailSeed,
  type RestoredTerminalTailSeed
} from './terminal-tail-restore-seed'
import { terminalLastOutput } from './terminal-tail-read'

/** A terminal's output from the history its daemon saved, for one whose process is gone with its record. */
export async function terminalHistoryTail(
  sessionId: string
): Promise<RestoredTerminalTailSeed | null> {
  try {
    const restored = await new HistoryReader(getDaemonHistoryDir()).detectColdRestore(sessionId, {
      ignoreCleanEnd: true
    })
    return restored ? buildRestoredTerminalTailSeed(restored.snapshotAnsi) : null
  } catch {
    return null
  }
}

export async function terminalHistoryLastOutput(sessionId: string): Promise<string | undefined> {
  const seed = await terminalHistoryTail(sessionId)
  return terminalLastOutput(
    seed ? { tailBuffer: seed.lines, tailPartialLine: seed.partialLine } : undefined
  )
}
