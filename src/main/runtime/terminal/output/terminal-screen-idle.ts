import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export type TerminalScreenIdleHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  isHandingMailTo(ptyId: string): boolean
  reapplyTitleStatus(ptyId: string, title: string): void
}

/** The idle status only a ready screen vouched for, on a terminal whose title states none. */
export class TerminalScreenIdle {
  constructor(private readonly host: TerminalScreenIdleHost) {}

  /** The status a title leaves: its own, or the screen-read idle a mail handoff still rests on. */
  settle(ptyId: string, reported: AgentStatus | null): AgentStatus | null {
    const pty = this.host.getPty(ptyId)
    if (!pty?.screenIdleAgent) {
      return reported
    }
    // Command Code repeats its statusless title every 5 s, which must not void the idle a notice is being typed on.
    if (reported === null && this.host.isHandingMailTo(ptyId)) {
      return 'idle'
    }
    pty.screenIdleAgent = null
    return reported
  }

  /** Drops a screen idle whose agent left the foreground; a notice being handed over settles it by its own read. */
  release(ptyId: string, inFront: TerminalAgent | null): void {
    if (this.host.getPty(ptyId)?.screenIdleAgent !== inFront && !this.host.isHandingMailTo(ptyId)) {
      this.withdraw(ptyId)
    }
  }

  /** Drops an idle that only a ready screen vouched for. */
  withdraw(ptyId: string): void {
    const pty = this.host.getPty(ptyId)
    if (!pty?.screenIdleAgent) {
      return
    }
    pty.screenIdleAgent = null
    this.host.reapplyTitleStatus(ptyId, pty.lastOscTitle ?? '')
  }
}
