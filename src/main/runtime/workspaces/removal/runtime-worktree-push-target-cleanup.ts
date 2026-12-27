import type { RuntimeLocalWorktreeRemovalFinishArgs } from './runtime-registered-local-worktree-removal'

export async function cleanupRemovedWorktreeGitLeftovers(
  args: RuntimeLocalWorktreeRemovalFinishArgs,
  worktree: { path: string; branch: string }
): Promise<void> {
  const { repo, target, removedPushTarget: pushTarget, store, localOptions: options } = args
  // Lazy: cold until a removal.
  const [{ cleanupUnusedWorktreePushTargetRemote }, { removeUnusedCreatedBranch }] =
    await Promise.all([
      import('../../../git/remotes/worktree-push-target-reconciliation'),
      import('../../../workspaces/removal/unused-created-branch-removal')
    ])
  await removeUnusedCreatedBranch({
    repoPath: repo.path,
    worktree,
    createdBranch: args.removedCreatedBranch,
    deleteBranch: args.deleteBranch,
    gitOptions: args.backgroundBranchProof ? { ...options, backgroundBranchProof: true } : options
  })
  await cleanupUnusedWorktreePushTargetRemote(
    repo.path,
    target.id,
    { instanceId: target.instanceId, pushTarget },
    store,
    options
  )
}
