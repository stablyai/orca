import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { NestedWorktreeRemovalApproval } from '../../../../shared/worktree/removal/nested-removal'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { WorktreeRemovalRoute } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import type { RemoveManagedWorktreeOptions } from '../catalog/runtime-worktree-selection'
import {
  assertRuntimeWorktreeRemovalTargetUnchanged,
  type ResolvedRuntimeWorktreeRemovalTarget
} from './runtime-worktree-removal-target'
import { OrcaRuntimeWithRemoveManagedWorktree } from './workspace-removal'

async function listRuntimeRemovalWorktrees(
  store: RuntimeStore,
  target: ResolvedRuntimeWorktreeRemovalTarget
): Promise<{ repoPath: string; route: WorktreeRemovalRoute; worktrees: GitWorktreeInfo[] }> {
  const { repo, hostId } = target
  if (!repo || !hostId) {
    throw new Error(`Repo not found: ${target.repoId}`)
  }
  if (isFolderRepo(repo)) {
    throw new Error('Nested worktree deletion is only available for Git workspaces.')
  }
  const [{ resolveWorktreeRemovalRoute }, { listWorktreesOnRemovalRoute }] = await Promise.all([
    import('../../../workspaces/removal/worktree-removal-execution-host-route'),
    import('./worktree-removal-route-listing')
  ])
  const route = resolveWorktreeRemovalRoute(hostId)
  const { registeredWorktrees } = await listWorktreesOnRemovalRoute(route, repo, store)
  return { repoPath: repo.path, route, worktrees: registeredWorktrees }
}

/** Lists what deleting the target would take with it: nested worktrees deepest-first, then the target. */
async function previewRuntimeNestedWorktreeRemoval(
  store: RuntimeStore,
  target: ResolvedRuntimeWorktreeRemovalTarget
): Promise<GitWorktreeInfo[]> {
  const [
    { repoPath, route, worktrees },
    { getNestedWorktreeRemovalPlan },
    { resolveWorktreeRemovalHome }
  ] = await Promise.all([
    listRuntimeRemovalWorktrees(store, target),
    import('../../../workspaces/removal/nested-worktree-removal-plan'),
    import('../../../workspaces/removal/worktree-removal-execution-host-route')
  ])
  return getNestedWorktreeRemovalPlan({
    repoPath,
    worktreePath: target.path,
    worktrees,
    home: resolveWorktreeRemovalHome(route)
  })
}

// Earlier deletions take time; refuse if this checkout's branch or HEAD moved since review.
async function assertRuntimeCheckoutUnchanged(
  store: RuntimeStore,
  target: ResolvedRuntimeWorktreeRemovalTarget,
  expected: GitWorktreeInfo
): Promise<void> {
  const [{ worktrees }, { assertNestedWorktreeRemovalApproval }] = await Promise.all([
    listRuntimeRemovalWorktrees(store, target),
    import('../../../workspaces/removal/nested-worktree-removal-plan')
  ])
  const current = worktrees.find((item) => areWorktreePathsEqual(item.path, expected.path))
  assertNestedWorktreeRemovalApproval(current ? [current] : [], [expected])
}

/** Re-checks the reviewed plan, deletes nested children, then the target itself. */
async function removeRuntimeApprovedNestedWorktrees(args: {
  store: RuntimeStore
  target: ResolvedRuntimeWorktreeRemovalTarget
  approved: readonly NestedWorktreeRemovalApproval[]
  force: boolean
  removeChild: (worktreeId: string) => Promise<RemoveWorktreeResult>
  removeTarget: () => Promise<RemoveWorktreeResult & { warning?: string }>
}): Promise<RemoveWorktreeResult & { warning?: string }> {
  if (!args.force) {
    throw new Error('Deleting nested worktrees requires an explicit confirmation.')
  }
  const [
    plan,
    {
      assertNestedWorktreeRemovalApproval,
      removeNestedWorktreePlanChildren,
      withNestedPreservedBranches
    }
  ] = await Promise.all([
    previewRuntimeNestedWorktreeRemoval(args.store, args.target),
    import('../../../workspaces/removal/nested-worktree-removal-plan')
  ])
  assertNestedWorktreeRemovalApproval(plan, args.approved)
  await assertRuntimeWorktreeRemovalTargetUnchanged(args.store, args.target)
  const children = await removeNestedWorktreePlanChildren(
    args.target.repoId,
    plan,
    async (id, child) => {
      await assertRuntimeWorktreeRemovalTargetUnchanged(args.store, args.target)
      await assertRuntimeCheckoutUnchanged(args.store, args.target, child)
      return args.removeChild(id)
    }
  )
  if (children.replacementCheckoutAtPath) {
    return children.preserved.length > 0
      ? { replacementCheckoutAtPath: true, nestedPreservedBranches: children.preserved }
      : { replacementCheckoutAtPath: true }
  }
  const { preserved } = children
  try {
    const parentCheckout = plan.at(-1)
    if (parentCheckout) {
      await assertRuntimeCheckoutUnchanged(args.store, args.target, parentCheckout)
    }
    const result = await args.removeTarget()
    return preserved.length > 0 ? { ...result, nestedPreservedBranches: preserved } : result
  } catch (error) {
    throw withNestedPreservedBranches(error, preserved)
  }
}

export abstract class RuntimeNestedWorktreeRemoval extends OrcaRuntimeWithRemoveManagedWorktree {
  async previewNestedManagedWorktreeRemoval(
    worktreeSelector: string,
    hostId?: string
  ): Promise<GitWorktreeInfo[]> {
    const cleanupHostId = parseExecutionHostId(hostId)?.id
    const target = await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId)
    return previewRuntimeNestedWorktreeRemoval(this.requireStore(), target)
  }

  async removeManagedWorktreeWithNested(
    worktreeSelector: string,
    approved: readonly NestedWorktreeRemovalApproval[],
    options: RemoveManagedWorktreeOptions = {}
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const cleanupHostId = parseExecutionHostId(options.hostId)?.id
    const target = await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId)
    return this.removeResolvedManagedWorktreeWithNested(target, approved, options)
  }

  async removeResolvedManagedWorktreeWithNested(
    target: ResolvedRuntimeWorktreeRemovalTarget,
    approved: readonly NestedWorktreeRemovalApproval[],
    options: RemoveManagedWorktreeOptions
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    return removeRuntimeApprovedNestedWorktrees({
      store: this.requireStore(),
      target,
      approved,
      force: options.force === true,
      // The parent's nested-worktree guard re-lists, so each child must be gone before the next step.
      removeChild: (worktreeId) =>
        this.removeManagedWorktree(`id:${worktreeId}`, {
          ...options,
          waitForBackgroundRemoval: true
        }),
      removeTarget: () => this.removeResolvedManagedWorktree(target, options)
    })
  }
}
