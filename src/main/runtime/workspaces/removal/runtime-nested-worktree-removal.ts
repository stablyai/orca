import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  keptForCheckoutAtPath,
  type RemoveWorktreeResult
} from '../../../../shared/worktree/create-types'
import type { NestedWorktreeRemovalApproval } from '../../../../shared/worktree/removal/nested-removal'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { assertNoLiveChildWorkerForRuntime } from './live-child-worker-refusal'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { WorktreeRemovalRoute } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import type {
  RemoveManagedWorktreeOptions,
  RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import { OrcaRuntimeWithRemoveManagedWorktree } from './workspace-removal'

async function listRuntimeRemovalWorktrees(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  hostId: ExecutionHostId | undefined
): Promise<{ repoPath: string; route: WorktreeRemovalRoute; worktrees: GitWorktreeInfo[] }> {
  const [
    { resolveWorktreeRemovalRepoOwner },
    { resolveWorktreeRemovalRoute },
    { listWorktreesOnRemovalRoute }
  ] = await Promise.all([
    import('../../../workspaces/removal/worktree-removal-repo-owner'),
    import('../../../workspaces/removal/worktree-removal-execution-host-route'),
    import('./worktree-removal-route-listing')
  ])
  const owner = resolveWorktreeRemovalRepoOwner(store, target.repoId, hostId)
  if (owner.kind === 'ambiguous') {
    throw new Error(
      `Workspace identity is ambiguous across hosts: ${target.id}. Retry with an explicit host.`
    )
  }
  if (owner.kind === 'missing') {
    throw new Error(`Repo not found: ${target.repoId}`)
  }
  if (isFolderRepo(owner.repo)) {
    throw new Error('Nested worktree deletion is only available for Git workspaces.')
  }
  const route = resolveWorktreeRemovalRoute(hostId ?? getRepoExecutionHostId(owner.repo))
  const { registeredWorktrees } = await listWorktreesOnRemovalRoute(route, owner.repo, store)
  return { repoPath: owner.repo.path, route, worktrees: registeredWorktrees }
}

/** Lists what deleting the target would take with it: nested worktrees deepest-first, then the target. */
async function previewRuntimeNestedWorktreeRemoval(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  hostId: ExecutionHostId | undefined
): Promise<GitWorktreeInfo[]> {
  const [
    { repoPath, route, worktrees },
    { getNestedWorktreeRemovalPlan },
    { resolveWorktreeRemovalHome }
  ] = await Promise.all([
    listRuntimeRemovalWorktrees(store, target, hostId),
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
  target: RuntimeWorktreeRemovalTarget,
  hostId: ExecutionHostId | undefined,
  expected: GitWorktreeInfo
): Promise<void> {
  const [{ worktrees }, { assertNestedWorktreeRemovalApproval }] = await Promise.all([
    listRuntimeRemovalWorktrees(store, target, hostId),
    import('../../../workspaces/removal/nested-worktree-removal-plan')
  ])
  const current = worktrees.find((item) => areWorktreePathsEqual(item.path, expected.path))
  assertNestedWorktreeRemovalApproval(current ? [current] : [], [expected])
}

/** Re-checks the reviewed plan, deletes nested children, then the target itself. */
async function removeRuntimeApprovedNestedWorktrees(args: {
  store: RuntimeStore
  target: RuntimeWorktreeRemovalTarget
  hostId: ExecutionHostId | undefined
  approved: readonly NestedWorktreeRemovalApproval[]
  force: boolean
  assertNoLiveChildWorker: (ids: readonly string[], hostId: ExecutionHostId | undefined) => void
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
    previewRuntimeNestedWorktreeRemoval(args.store, args.target, args.hostId),
    import('../../../workspaces/removal/nested-worktree-removal-plan')
  ])
  assertNestedWorktreeRemovalApproval(plan, args.approved)
  const repo = args.hostId
    ? undefined
    : args.store.getRepos().find((item) => item.id === args.target.repoId)
  args.assertNoLiveChildWorker(
    plan.map((entry) => composeWorktreeId(args.target.repoId, entry.path)),
    args.hostId ?? (repo ? getRepoExecutionHostId(repo) : undefined)
  )
  const children = await removeNestedWorktreePlanChildren(
    args.target.repoId,
    plan,
    async (id, child) => {
      await assertRuntimeCheckoutUnchanged(args.store, args.target, args.hostId, child)
      return args.removeChild(id)
    }
  )
  if (children.replacementCheckoutAtPath) {
    return children.preserved.length > 0
      ? { ...keptForCheckoutAtPath(children), nestedPreservedBranches: children.preserved }
      : keptForCheckoutAtPath(children)
  }
  const { preserved } = children
  try {
    const parentCheckout = plan.at(-1)
    if (parentCheckout) {
      await assertRuntimeCheckoutUnchanged(args.store, args.target, args.hostId, parentCheckout)
    }
    const result = await args.removeTarget()
    return preserved.length > 0 ? { ...result, nestedPreservedBranches: preserved } : result
  } catch (error) {
    throw withNestedPreservedBranches(error, preserved)
  }
}

export abstract class RuntimeNestedWorktreeRemoval extends OrcaRuntimeWithRemoveManagedWorktree {
  assertNoLiveChildWorker(targetIds: string | readonly string[], hostId?: ExecutionHostId): void {
    const getDb = () => this.getExistingOrchestrationDb()
    const probe = (h: string) =>
      this.getLivePtyForHandle(h)?.pty ??
      this.getRetainedHandlePty(h) ??
      (this.handles.get(h)?.runtimeId === this.runtimeId
        ? this.ptysById.get(this.getLiveLeafForHandle(h).leaf.ptyId ?? '')
        : undefined)
    assertNoLiveChildWorkerForRuntime(
      this.store,
      this.ptysById.values(),
      getDb,
      probe,
      targetIds,
      hostId
    )
  }

  async previewNestedManagedWorktreeRemoval(
    worktreeSelector: string,
    hostId?: string
  ): Promise<GitWorktreeInfo[]> {
    const cleanupHostId = parseExecutionHostId(hostId)?.id
    const target = await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId)
    return previewRuntimeNestedWorktreeRemoval(this.requireStore(), target, cleanupHostId)
  }

  async removeManagedWorktreeWithNested(
    worktreeSelector: string,
    approved: readonly NestedWorktreeRemovalApproval[],
    options: RemoveManagedWorktreeOptions = {}
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const cleanupHostId = parseExecutionHostId(options.hostId)?.id
    const target = await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId)
    return removeRuntimeApprovedNestedWorktrees({
      store: this.requireStore(),
      target,
      hostId: cleanupHostId,
      approved,
      force: options.force === true,
      assertNoLiveChildWorker: (ids, hostId) => this.assertNoLiveChildWorker(ids, hostId),
      // The parent's nested-worktree guard re-lists, so each child must be gone before the next step.
      removeChild: (worktreeId) =>
        this.removeManagedWorktree(`id:${worktreeId}`, {
          ...options,
          waitForBackgroundRemoval: true
        }),
      removeTarget: () => this.removeManagedWorktree(worktreeSelector, options)
    })
  }
}
