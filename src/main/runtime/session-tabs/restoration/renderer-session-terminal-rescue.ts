import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'

export type RendererTerminalRescueHost = {
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  paneOfPty: PtyPaneOf
  /** The command a mobile create still waits to run in the tab. */
  getPendingStartupCommand(worktreeId: string, tabId: string): string | undefined
  hasSpawnCommand(ptyId: string): boolean
  noteSpawnCommand(ptyId: string, command: string): void
  getPtyController(): Pick<RuntimePtyController, 'write'> | null
}

/** Finds the live shell of a tab the window opened for a mobile create, and starts the command it missed. */
export class RendererTerminalRescue {
  constructor(private readonly host: RendererTerminalRescueHost) {}

  findRegisteredPty(worktreeId: string, tabId: string): RuntimePtyWorktreeRecord | null {
    for (const pty of this.host.getPtys().values()) {
      if (pty.worktreeId !== worktreeId) {
        continue
      }
      const recorded = this.host.paneOfPty(pty)
      if (
        recorded.tabId === tabId &&
        pty.connected &&
        parsePaneKey(recorded.paneKey ?? '')?.leafId
      ) {
        return pty
      }
    }
    return null
  }

  // Unregistered-pane shells are still real terminals rollback must not kill (#7718).
  hasLiveShell(worktreeId: string, tabId: string): boolean {
    for (const pty of this.host.getPtys().values()) {
      if (
        pty.worktreeId === worktreeId &&
        this.host.paneOfPty(pty).tabId === tabId &&
        pty.connected
      ) {
        return true
      }
    }
    return false
  }

  // A stalled create may leave an agent tab bound to a plain shell (#7587, STA-3214), bypassing pending recovery; absent recorded startup proves it never ran, so deliver it now.
  deliverPendingStartupCommand(worktreeId: string, tabId: string): void {
    const command = this.host.getPendingStartupCommand(worktreeId, tabId)
    if (!command) {
      return
    }
    const pty = this.findRegisteredPty(worktreeId, tabId)
    if (!pty || this.host.hasSpawnCommand(pty.ptyId)) {
      return
    }
    const controller = this.host.getPtyController()
    if (controller?.write(pty.ptyId, command, 'launch')) {
      // Write Enter separately so long commands cannot swallow it.
      controller.write(pty.ptyId, '\r', 'launch')
      this.host.noteSpawnCommand(pty.ptyId, command)
    }
  }
}
