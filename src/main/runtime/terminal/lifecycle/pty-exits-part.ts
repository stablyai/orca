import type { RuntimeApi } from '../../parts/part-api'
import type { PTY_EXITS_API, PtyExits, PtyExitsDeps } from './pty-exits-contract'

export class PtyExitsPart implements PtyExits, RuntimeApi<typeof PTY_EXITS_API> {
  constructor(private readonly deps: PtyExitsDeps) {}

  /** Not async: the later steps run in the same tick, before the returned promise settles. */
  onPtyExit(...exit: Parameters<PtyExits['onPtyExit']>): ReturnType<PtyExits['onPtyExit']> {
    const { records, hostMoves, sidebar, ending } = this.deps
    const [ptyId] = exit
    const activity = sidebar.sidebarFacts?.workspaceActivity
    // Read first: the exit may prune the PTY's record.
    const shownIn = activity?.workspacesOfPty(ptyId)
    const worktreeId = records.ptysById.get(ptyId)?.worktreeId
    const ended = ending.endPty(...exit)
    if (worktreeId) {
      hostMoves.orcadMigration.installDeferredShellHistory(worktreeId)
    }
    activity?.refreshWorkspaces(shownIn ?? [])
    return ended
  }
}
