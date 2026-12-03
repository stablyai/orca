import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import type { WorkspaceCleanupEvaluation } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { withWorkspaceCleanupTimeout } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import { errorMessage } from '../../../shared/errors/error-message'

/** Revalidate opt-in and hard holds after teardown awaits and immediately before forced deletion. */
export function createWorkspaceCleanupDiscardGuard(args: {
  workspace: WorkspaceCleanupWorkspace
  readCurrent: () => Promise<WorkspaceCleanupWorkspace[]>
  decide: (workspaces: WorkspaceCleanupWorkspace[]) => Promise<WorkspaceCleanupEvaluation[]>
  signal?: AbortSignal
}): (checkout: GitWorktreeInfo) => Promise<void> {
  const expected = args.workspace.input.git.localBranch
  const worktreeId = args.workspace.ref.worktreeId
  return async (checkout) => {
    try {
      args.signal?.throwIfAborted()
      if (!expected || checkout.branch !== expected.ref || checkout.head !== expected.head) {
        throw new Error('Checkout branch or HEAD changed before automatic discard.')
      }
      const current = await args.readCurrent()
      // The caller owns this removing marker; sibling removals still retain their real state.
      const guarded = current.map((row) =>
        row.ref.worktreeId === worktreeId ? { ...row, removing: false } : row
      )
      const decisions = await args.decide(guarded)
      args.signal?.throwIfAborted()
      const index = guarded.findIndex((row) => row.ref.worktreeId === worktreeId)
      const decision = decisions[index]
      const branch = guarded[index]?.input.git.localBranch
      if (
        index === -1 ||
        decisions.some((row) => row.action === 'keep') ||
        decision?.action !== 'delete' ||
        decision.discardLocalChanges !== true ||
        branch?.ref !== expected.ref ||
        branch.head !== expected.head
      ) {
        throw new Error('Workspace is no longer eligible for automatic discard; files were kept.')
      }
      const identity = await withWorkspaceCleanupTimeout(
        (signal) =>
          Promise.all([
            gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], { cwd: checkout.path, signal }),
            gitExecFileAsync(['symbolic-ref', '-q', 'HEAD'], { cwd: checkout.path, signal })
          ]),
        15_000,
        'Could not verify the checkout before automatic discard.',
        args.signal
      )
      if (
        identity[0].stdout.trim() !== expected.head ||
        identity[1].stdout.trim() !== expected.ref
      ) {
        throw new Error('Checkout branch or HEAD changed before automatic discard.')
      }
    } catch (error) {
      // A veto must never enter leftover-delete recovery, including after partial preparation.
      throw new CheckoutIdentityRefusal(errorMessage(error))
    }
  }
}
