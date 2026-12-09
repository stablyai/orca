import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { HistoryReader } from '../../history/restoration/history-reader'
import { getRecoveredHistorySeedSegments } from '../../history/seed-transfer/terminal-history-seed-segments'
import { buildFreshShellViewportSequence } from '../../../../shared/terminal/viewport/terminal-fresh-shell-viewport'

export function resolveHistorySeedSourceSessionId(
  opts: PtySpawnOptions,
  sessionId: string
): string | undefined {
  return !opts.attachOnly &&
    opts.historySeedFromSessionId &&
    opts.historySeedFromSessionId !== sessionId &&
    (opts.isNewSession === true || opts.sessionId === undefined)
    ? opts.historySeedFromSessionId
    : undefined
}

export async function readHistorySeedSegmentsFromSource(
  historyReader: HistoryReader | null,
  sourceSessionId: string | undefined,
  wslDistro: string | undefined,
  effectiveRows: number
): Promise<readonly string[] | null> {
  if (!historyReader || !sourceSessionId) {
    return null
  }
  const detection = await historyReader.detectColdRestoreState(sourceSessionId, { wslDistro })
  if (detection.status !== 'restored') {
    return null
  }
  return getRecoveredHistorySeedSegments(
    detection.restoreInfo,
    buildFreshShellViewportSequence(effectiveRows, process.platform === 'win32')
  )
}
