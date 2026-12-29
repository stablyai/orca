import { readWslGuestPaneShellCwd } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-guest-foreground'
import type { WslMoveRestoreHintPane } from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-restore-hints'
import { readWslGuestProcessTable } from '../../wsl/execution/wsl-guest-process-table'

/** Each live bridge pane's shell folder by session, since a pane can move to another tab meanwhile; one process read per distro. */
export async function readWslMovePaneShellCwds(
  panes: readonly WslMoveRestoreHintPane[]
): Promise<Map<string, string>> {
  const cwds = new Map<string, string>()
  const distros = new Set(panes.flatMap((pane) => (pane.wslDistro ? [pane.wslDistro] : [])))
  for (const distro of distros) {
    const rows = await readWslGuestProcessTable(distro)
    for (const pane of panes) {
      const cwd =
        rows && pane.wslDistro === distro
          ? readWslGuestPaneShellCwd(rows, pane.shellPaneKey ?? pane.paneKey)
          : null
      if (cwd) {
        cwds.set(pane.sessionId, cwd)
      }
    }
  }
  return cwds
}
