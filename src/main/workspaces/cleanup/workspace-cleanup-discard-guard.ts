import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import {
  evaluateWorkspaceCleanup,
  type WorkspaceCleanupEvaluation
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { withWorkspaceCleanupTimeout } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import { errorMessage } from '../../../shared/errors/error-message'
import { retainCleanupDetachedHead } from '../../git/refs/maintenance/retained-cleanup-detached-head'
import { workspaceCleanupCheckoutRef } from '../../../shared/workspace-cleanup/workspace-cleanup-candidate-fields'
import { readWorkspaceCleanupLocalFileActivity } from './workspace-cleanup-local-file-activity'
import { readWorktreeAtRiskLocalFiles } from '../../git/worktrees/removal/worktree-at-risk-local-files'

type DiscardHead = { ref: string | null; head: string }

function discardHead(workspace: WorkspaceCleanupWorkspace): DiscardHead | undefined {
  const git = workspace.input.git
  return git.localBranch ?? (git.detachedHead ? { ref: null, head: git.detachedHead } : undefined)
}

export async function verifyWorkspaceCleanupDiscardHead(
  checkout: GitWorktreeInfo,
  expected: DiscardHead,
  parentSignal?: AbortSignal
): Promise<void> {
  if (
    !/^[0-9a-f]{40}$/.test(expected.head) ||
    workspaceCleanupCheckoutRef(checkout.branch) !== expected.ref ||
    checkout.head !== expected.head
  ) {
    throw new Error('Checkout branch or HEAD changed before automatic discard.')
  }
  await withWorkspaceCleanupTimeout(
    async (signal) => {
      const verify = async () => {
        const identity = await Promise.all([
          gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], { cwd: checkout.path, signal }),
          gitExecFileAsync(['rev-parse', '--symbolic-full-name', 'HEAD'], {
            cwd: checkout.path,
            signal
          })
        ])
        if (
          identity[0].stdout.trim() !== expected.head ||
          workspaceCleanupCheckoutRef(identity[1].stdout.trim()) !== expected.ref
        ) {
          throw new Error('Checkout branch or HEAD changed before automatic discard.')
        }
      }
      await verify()
      if (expected.ref === null) {
        // A detached commit needs a durable ref before its last checkout disappears.
        await retainCleanupDetachedHead(expected.head, { cwd: checkout.path, signal })
        await verify()
      }
    },
    15_000,
    'Could not verify the checkout before automatic discard.',
    parentSignal
  )
}

/** Revalidate opt-in and hard holds after teardown awaits and immediately before forced deletion. */
export function createWorkspaceCleanupDiscardGuard(args: {
  workspace: WorkspaceCleanupWorkspace
  readCurrent: () => Promise<WorkspaceCleanupWorkspace[]>
  decide: (workspaces: WorkspaceCleanupWorkspace[]) => Promise<WorkspaceCleanupEvaluation[]>
  heldNow?: () => boolean
  now?: () => number
  signal?: AbortSignal
}): (checkout: GitWorktreeInfo) => Promise<void> {
  const expected = discardHead(args.workspace)
  const worktreeId = args.workspace.ref.worktreeId
  return async (checkout) => {
    try {
      args.signal?.throwIfAborted()
      if (
        !expected ||
        workspaceCleanupCheckoutRef(checkout.branch) !== expected.ref ||
        checkout.head !== expected.head
      ) {
        throw new Error('Checkout branch or HEAD changed before automatic discard.')
      }
      await verifyWorkspaceCleanupDiscardHead(checkout, expected, args.signal)
      const current = await args.readCurrent()
      // The caller owns this removing marker; sibling removals still retain their real state.
      const guarded = current.map((row) =>
        row.ref.worktreeId === worktreeId ? { ...row, removing: false } : row
      )
      const decisions = await args.decide(guarded)
      args.signal?.throwIfAborted()
      const index = guarded.findIndex((row) => row.ref.worktreeId === worktreeId)
      const decision = decisions[index]
      const currentWorkspace = guarded[index]
      const branch = currentWorkspace ? discardHead(currentWorkspace) : undefined
      if (
        index === -1 ||
        decisions.some((row) => row.action === 'keep' && row.cause !== 'removing') ||
        decision?.action !== 'delete' ||
        decision.discardLocalChanges !== true ||
        branch?.ref !== expected.ref ||
        branch.head !== expected.head
      ) {
        throw new Error('Workspace is no longer eligible for automatic discard; files were kept.')
      }
      const ignoredFiles =
        currentWorkspace.policy.rules.keepWhen === 'any-local-files'
          ? await readWorktreeAtRiskLocalFiles({
              worktreePath: checkout.path,
              mainCheckoutPath: currentWorkspace.repo.path,
              gitOptions: { signal: args.signal }
            })
          : undefined
      // Resample paths too: a new ignored file can appear during the decision await.
      const activity = await readWorkspaceCleanupLocalFileActivity(
        checkout.path,
        ignoredFiles,
        args.signal,
        currentWorkspace.policy.rules.keepWhen
      )
      args.signal?.throwIfAborted()
      if (activity === null || args.heldNow?.()) {
        throw new Error('Discard evidence changed or is incomplete; files were kept.')
      }
      const finalDecision = evaluateWorkspaceCleanup(
        {
          ...currentWorkspace.input,
          lastActivityAt: Math.max(currentWorkspace.input.lastActivityAt, activity ?? 0),
          git: { ...currentWorkspace.input.git, localChangesLastActivityAt: activity }
        },
        currentWorkspace.policy,
        (args.now ?? Date.now)()
      )
      if (finalDecision.action !== 'delete' || finalDecision.discardLocalChanges !== true) {
        throw new Error('Workspace is no longer eligible for automatic discard; files were kept.')
      }
    } catch (error) {
      // A veto must never enter leftover-delete recovery, including after partial preparation.
      throw new CheckoutIdentityRefusal(errorMessage(error))
    }
  }
}
