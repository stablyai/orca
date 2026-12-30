import { cleanupGate, cleanupTarget } from '../../../workspaces/removal/cleanup-gate'
import type { PtyExits, PtyExitsDeps } from './pty-exits-contract'

export class PtyExitsPart implements PtyExits {
  constructor(private readonly deps: PtyExitsDeps) {}

  /** Not async: the later steps run in the same tick, before the returned promise settles. */
  onPtyExit(...exit: Parameters<PtyExits['onPtyExit']>): ReturnType<PtyExits['onPtyExit']> {
    const { records, hostMoves, sidebar, ending } = this.deps
    const [ptyId] = exit
    const activity = sidebar.sidebarFacts?.workspaceActivity
    // Read first: the exit may prune the PTY's record.
    const shownIn = activity?.workspacesOfPty(ptyId)
    const record = records.ptysById.get(ptyId)
    const worktreeId = record?.worktreeId
    const ended = ending.endPty(...exit)
    if (worktreeId) {
      cleanupGate.changed(
        cleanupTarget(worktreeId, record.connectionId ? `ssh:${record.connectionId}` : 'local')
      )
      hostMoves.orcadMigration.installDeferredShellHistory(worktreeId)
    }
    activity?.refreshWorkspaces(shownIn ?? [])
    return ended
  }
}
