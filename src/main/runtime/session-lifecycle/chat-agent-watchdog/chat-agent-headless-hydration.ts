import {
  ptyInList,
  type RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'

/** The workspaces a headless host has live local terminals in, noted as each terminal is filed, so the watchdog
 *  can fill their tab lists once without reading every terminal record. */
export class ChatAgentHeadlessHydration {
  private readonly worktreeByPty = new Map<string, string>()
  private readonly hydrated = new Set<string>()

  note(pty: RuntimePtyWorktreeRecord): void {
    if (pty.connectionId === null && ptyInList(pty, 'host')) {
      this.worktreeByPty.set(pty.ptyId, pty.worktreeId)
    } else {
      this.worktreeByPty.delete(pty.ptyId)
    }
  }

  /** Each workspace with a connected terminal and no tab list yet, once. */
  takeDue(
    ptyOf: (ptyId: string) => RuntimePtyWorktreeRecord | undefined,
    hasTabs: (worktreeId: string) => boolean
  ): string[] {
    const due: string[] = []
    for (const [ptyId, worktreeId] of this.worktreeByPty) {
      const pty = ptyOf(ptyId)
      if (!pty || pty.worktreeId !== worktreeId || this.hydrated.has(worktreeId)) {
        this.worktreeByPty.delete(ptyId)
      } else if (pty.connected && !hasTabs(worktreeId)) {
        // Once per workspace: one with no tabs to restore would otherwise be read again every heartbeat.
        this.hydrated.add(worktreeId)
        this.worktreeByPty.delete(ptyId)
        due.push(worktreeId)
      }
    }
    return due
  }
}
