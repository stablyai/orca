import type { RuntimeLocalWorktreeRemovalFinishArgs } from './runtime-registered-local-worktree-removal'

export async function cleanupRemovedWorktreePushTarget(
  args: RuntimeLocalWorktreeRemovalFinishArgs
): Promise<void> {
  const { repo, target, removedPushTarget: pushTarget, store, localOptions: options } = args
  // Lazy: worktree-remote holds the whole create/push-target stack, cold until a removal.
  const { cleanupUnusedWorktreePushTargetRemote } =
    await import('../../../ipc/worktrees/worktree-remote')
  await cleanupUnusedWorktreePushTargetRemote(
    repo.path,
    target.id,
    { instanceId: target.instanceId, pushTarget },
    store,
    options
  )
}
