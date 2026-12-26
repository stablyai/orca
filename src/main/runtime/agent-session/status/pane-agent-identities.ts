import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { isShellInFront } from '../../terminal/input/terminal-command-paint-record'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'

type PtyId = string | null | undefined

/** Which agent a pane holds. What Orca launched outranks what was seen in the foreground. */
export class PaneAgentIdentities {
  constructor(private readonly records: Pick<TerminalRecords, 'ptysById'>) {}

  paneAgent(ptyId: PtyId): TerminalAgent | null {
    const pty = this.recordOf(ptyId)
    return pty?.launchAgent ?? pty?.foregroundAgent ?? pty?.launchCommandAgent ?? null
  }

  paneTuiAgent(ptyId: PtyId): TuiAgent | null {
    const agent = this.paneAgent(ptyId)
    return isTuiAgent(agent) ? agent : null
  }

  /** What Orca launched outranks the program in front; a launch command's agent stops counting once its shell is back. */
  inputAgent(ptyId: string): TerminalAgent | null {
    const pty = this.recordOf(ptyId)
    return (
      pty?.launchAgent ??
      pty?.foregroundAgent ??
      (pty && !isShellInFront(pty) ? pty.launchCommandAgent : null) ??
      null
    )
  }

  private recordOf(ptyId: PtyId): RuntimePtyWorktreeRecord | undefined {
    return ptyId ? this.records.ptysById.get(ptyId) : undefined
  }
}
