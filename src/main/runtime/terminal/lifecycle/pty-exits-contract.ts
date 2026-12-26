import type { RuntimeBots } from '../../agent-session/runtime-bots-contract'
import type { HostMoves } from '../../hosts/host-moves-contract'
import type { Late } from '../../parts/late'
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
  bots: Late<RuntimeBots, 'questionReconciler'>
}

/** What the runtime service offers its callers from here. */
export const PTY_EXITS_API = ['onPtyExit'] as const
