import type { PtyExits, PtyExitsDeps } from './pty-exits-contract'

export class PtyExitsPart implements PtyExits {
  constructor(private readonly deps: PtyExitsDeps) {}

  /** Not async: the later steps run in the same tick, before the returned promise settles. */
  onPtyExit(...exit: Parameters<PtyExits['onPtyExit']>): ReturnType<PtyExits['onPtyExit']> {
    const { records, hostMoves, sidebar, ending, bots } = this.deps
    const [ptyId] = exit
    const activity = sidebar.sidebarFacts?.workspaceActivity
    // Read first: the exit may prune the PTY's record and drop its handle.
    const shownIn = activity?.workspacesOfPty(ptyId)
    const worktreeId = records.ptysById.get(ptyId)?.worktreeId
    const handle = records.handleByPtyId.get(ptyId)
    const ended = ending.endPty(...exit)
    if (handle) {
      // A shell taker's questions are decided at its exit.
      const decide = () => bots().questionReconciler?.terminalChanged(`terminal:${handle}`, false)
      void ended.then(decide, decide)
    }
    if (worktreeId) {
      hostMoves.orcadMigration.installDeferredShellHistory(worktreeId)
    }
    activity?.refreshWorkspaces(shownIn ?? [])
    return ended
  }
}
