import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import { replayTerminalSnapshot } from './terminal-checkpoint-serializer'
import type { ColdRestoreInfo } from './terminal-history-cold-restore-info'
import { isDeepHistory } from './terminal-history-depth'

/** The newest rows only, for a reader that keeps no more than the default depth. */
export async function cutToDefaultDepth(info: ColdRestoreInfo): Promise<ColdRestoreInfo> {
  const rows = info.scrollbackLines ?? 0
  if (!isDeepHistory(rows)) {
    return info
  }
  const emulator = await replayTerminalSnapshot(
    {
      ...info,
      scrollbackLines: rows,
      // Normal-screen snapshotAnsi already includes scrollback.
      scrollbackAnsi: info.modes.alternateScreen ? info.scrollbackAnsi : ''
    },
    { scrollbackRows: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT }
  )
  try {
    const { cwd: _cwd, ...cut } = emulator.getSnapshot()
    return { ...info, ...cut }
  } finally {
    emulator.dispose()
  }
}
