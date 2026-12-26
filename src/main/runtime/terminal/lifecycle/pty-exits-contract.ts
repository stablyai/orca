import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { HostMoves } from '../../hosts/host-moves-contract'
import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { PtyEnding } from './pty-ending-contract'

/** The entry point for a process exit: ends the PTY, then refreshes what showed it. */
export type PtyExits = {
  onPtyExit: PtyEnding['endPty']
}

export type PtyExitsDeps = {
  records: TerminalRecords
  hostMoves: HostMoves
  sidebar: SidebarInputs
  ending: PtyEnding
  restarts: Pick<PaneRestarts, 'forgetPtyAgentSuspension'>
}

/** What the runtime service offers its callers from here. */
export const PTY_EXITS_API = ['onPtyExit'] as const
