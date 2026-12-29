import type { HostMoves } from '../../hosts/host-moves-contract'
import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import type { WorkspaceCreations } from '../../workspaces/creation/workspace-creations-contract'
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
  workspaceCreation: WorkspaceCreations
  ending: PtyEnding
}
