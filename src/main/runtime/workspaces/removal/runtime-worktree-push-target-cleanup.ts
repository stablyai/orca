import type { RuntimeLocalWorktreeRemovalFinishArgs } from './runtime-registered-local-worktree-removal'

export async function cleanupRemovedWorktreePushTarget(
  args: RuntimeLocalWorktreeRemovalFinishArgs
): Promise<void> {
  const { repo, target, removedPushTarget: pushTarget, store, localOptions: options } = args
  // Lazy: cold until a removal.
  const { cleanupUnusedWorktreePushTargetRemote } =
    await import('../../../git/remotes/worktree-push-target-reconciliation')
  await cleanupUnusedWorktreePushTargetRemote(
    repo.path,
    target.id,
    { instanceId: target.instanceId, pushTarget },
    store,
    options
  )
}
