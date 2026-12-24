import { OrcaRuntimeWithClientTerminalScrollback } from '../../terminal/output/runtime-client-scrollback'
import type { WslMoveLiveTerminal } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-gate-facts'

import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../../terminal/lifecycle/pty-controller-inventory-budget'

// Longer than the 5 s a distro goes unconfirmed after one of its panes exits (WSL_STOP_CONFIRM_MS).
const AFTER_SLEEP_CENSUS_WAIT_MS = 10_000
const AFTER_SLEEP_CENSUS_RETRY_MS = 250

export abstract class OrcaRuntimeWithWslMoveTerminalFacts extends OrcaRuntimeWithClientTerminalScrollback {
  /** The pane a live terminal shows, including one the window has not reopened since a relaunch. */
  wslMovePaneKeyForPty(ptyId: string): string | null {
    const pty = this.ptysById.get(ptyId)
    return pty ? this.paneOfPty(pty).paneKey : null
  }

  /**
   * Records the daemon's running sessions before a move's gate reads them: after a relaunch the
   * window restores panes before they attach, and without this a busy one would go unseen. False
   * when the census failed or did not finish within the inventory's own list budget; the worktree
   * read is inside that bound too, so nothing here can hold a move.
   */
  async refreshWslMoveLiveTerminals(): Promise<boolean> {
    const deadline = Date.now() + PTY_CONTROLLER_LIST_TIMEOUT_MS
    const census = (async () => {
      const worktrees = [...(await this.getResolvedWorktreeMap()).values()]
      return (
        (await this.refreshPtyWorktreeRecordsFromController(worktrees, null, deadline)) !== null
      )
    })().catch(() => false)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()))
    })
    try {
      return await Promise.race([census, late])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The census right after a Sleep. A WSL pane that just exited holds up its projects' worktree
   * read, and an exit landing mid-listing voids it, so a failed one is read again for a while.
   */
  async refreshWslMoveLiveTerminalsAfterSleep(): Promise<boolean> {
    const giveUpAt = Date.now() + AFTER_SLEEP_CENSUS_WAIT_MS
    while (!(await this.refreshWslMoveLiveTerminals())) {
      if (Date.now() >= giveUpAt) {
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, AFTER_SLEEP_CENSUS_RETRY_MS))
    }
    return true
  }

  /** This desktop's live terminals in the workspaces, for a WSL move's gate and pause. */
  listWslMoveLiveTerminals(workspaceIds: readonly string[]): WslMoveLiveTerminal[] {
    const terminals = new Map<string, WslMoveLiveTerminal>()
    for (const workspaceId of workspaceIds) {
      // Local only: a same-id SSH twin's terminals are another host's.
      for (const ptyId of this.getLivePtyIdsForWorktree(workspaceId, 'every', undefined, {
        resolvedConnectionId: null
      })) {
        const pty = this.ptysById.get(ptyId)
        terminals.set(ptyId, {
          ptyId,
          workspaceId,
          paneKey: pty ? this.paneOfPty(pty).paneKey : null,
          wslDistro: pty?.wslDistro ?? null,
          foregroundAgent: pty?.foregroundAgent ?? null
        })
      }
    }
    return [...terminals.values()]
  }
}
