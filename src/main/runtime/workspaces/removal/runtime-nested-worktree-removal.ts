import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  keptForCheckoutAtPath,
  type RemoveWorktreeResult
} from '../../../../shared/worktree/create-types'
import type { NestedWorktreeRemovalApproval } from '../../../../shared/worktree/removal/nested-removal'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { assertNoLiveChildWorkerForRuntime } from './live-child-worker-refusal'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { WorktreeRemovalRoute } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import {
  worktreeRemovalTargetHost,
  type RemoveManagedWorktreeOptions,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import type { AcceptedCheckoutGuard } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import {
  assertRuntimeWorktreeRemovalTargetUnchanged,
  captureCheckoutGuardForRemovalTarget,
  worktreeRemovalTargetFromKnownCheckout
} from './runtime-worktree-removal-target'
import { OrcaRuntimeWithRemoveManagedWorktree } from './workspace-removal'
import { readUnattendedSetupTrustContext } from '../../../workspace-hooks/effective-hook-config'
import {
  RuntimeWorkspaceArchive,
  type ArchiveManagedWorktreeOptions,
  type ArchiveManagedWorktreeResult,
  type RestoreArchivedWorktreeOptions,
  type RestoreArchivedWorktreeResult
} from '../archive/runtime-workspace-archive'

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
  const owner = target.owner ?? resolveWorktreeRemovalRepoOwner(store, target.repoId, hostId)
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
  removeChild: (
    worktreeId: string,
    child: GitWorktreeInfo,
    checkoutGuard?: AcceptedCheckoutGuard
  ) => Promise<RemoveWorktreeResult>
  removeTarget: () => Promise<RemoveWorktreeResult & { warning?: string }>
}): Promise<RemoveWorktreeResult & { warning?: string }> {
  if (!args.force) {
    throw new Error('Deleting nested worktrees requires an explicit confirmation.')
  }
  await args.target.checkoutGuard?.verify()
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
    : args.target.owner?.kind === 'resolved'
      ? args.target.owner.repo
      : args.store.getRepos().find((item) => item.id === args.target.repoId)
  args.assertNoLiveChildWorker(
    plan.map((entry) => composeWorktreeId(args.target.repoId, entry.path)),
    args.hostId ?? (repo ? getRepoExecutionHostId(repo) : undefined)
  )
  await assertRuntimeWorktreeRemovalTargetUnchanged(args.store, args.target)
  // Bind each approved nested child to its current checkout marker before deleting any sibling.
  const childGuards = new Map<string, AcceptedCheckoutGuard | undefined>()
  for (const child of plan.slice(0, -1)) {
    const childId = composeWorktreeId(args.target.repoId, child.path)
    childGuards.set(
      child.path,
      await captureCheckoutGuardForRemovalTarget(
        args.store,
        { id: childId, repoId: args.target.repoId, path: child.path, owner: args.target.owner },
        args.hostId
      )
    )
  }
  const children = await removeNestedWorktreePlanChildren(
    args.target.repoId,
    plan,
    async (id, child) => {
      await assertRuntimeCheckoutUnchanged(args.store, args.target, args.hostId, child)
      await assertRuntimeWorktreeRemovalTargetUnchanged(args.store, args.target)
      const childGuard = childGuards.get(child.path)
      await childGuard?.verify()
      return args.removeChild(id, child, childGuard)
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
  private readonly workspaceArchive = new RuntimeWorkspaceArchive({
    requireStore: () => this.requireStore(),
    resolveRemovalTarget: (selector, hostId) => this.resolveWorktreeRemovalTarget(selector, hostId),
    removeManagedWorktree: (selector, options) => this.removeManagedWorktree(selector, options),
    getLocalGitExecutionOptionArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo),
    readSetupTrust: () => readUnattendedSetupTrustContext(this),
    invalidateScan: (repoId) => {
      this.invalidateResolvedWorktreeCache()
      this.invalidateWorktreeScanCacheForRepo(repoId)
    },
    notifyWorktreesChanged: (repoId) => this.notifyWorktreesChanged(repoId),
    showManagedWorktree: (selector, hostId) => this.showManagedWorktree(selector, hostId),
    emitWorktreeLifecycle: (event) => this.emitWorktreeLifecycle(event)
  })

  archiveManagedWorktree(
    worktreeSelector: string,
    options?: ArchiveManagedWorktreeOptions
  ): Promise<ArchiveManagedWorktreeResult> {
    return this.workspaceArchive.archive(worktreeSelector, options)
  }

  restoreArchivedWorktree(
    worktreeSelector: string,
    options?: RestoreArchivedWorktreeOptions
  ): Promise<RestoreArchivedWorktreeResult> {
    return this.workspaceArchive.restore(worktreeSelector, options)
  }

  assertNoLiveChildWorker(targetIds: string | readonly string[], hostId?: ExecutionHostId): void {
    assertNoLiveChildWorkerForRuntime(
      this.store,
      this.ptysById.values(),
      (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
      this.handles,
      () => this.getExistingOrchestrationDb(),
      targetIds,
      hostId
    )
  }

  async previewNestedManagedWorktreeRemoval(
    worktreeSelector: string,
    hostId?: string
  ): Promise<GitWorktreeInfo[]> {
    const cleanupHostId = parseExecutionHostId(hostId)?.id
    const target = await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId, {
      skipCheckoutGuard: true
    })
    return previewRuntimeNestedWorktreeRemoval(this.requireStore(), target, cleanupHostId)
  }

  async removeManagedWorktreeWithNested(
    worktreeSelector: string,
    approved: readonly NestedWorktreeRemovalApproval[],
    options: RemoveManagedWorktreeOptions = {}
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const { resolvedTarget, ...removalOptions } = options
    const cleanupHostId = parseExecutionHostId(options.hostId)?.id
    const target =
      resolvedTarget ?? (await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId))
    const hostId = worktreeRemovalTargetHost(target, cleanupHostId)
    const store = this.requireStore()
    return removeRuntimeApprovedNestedWorktrees({
      store,
      target,
      hostId,
      approved,
      force: options.force === true,
      assertNoLiveChildWorker: (ids, targetHostId) =>
        this.assertNoLiveChildWorker(ids, targetHostId),
      // The parent's nested-worktree guard re-lists, so each child must be gone before the next step.
      removeChild: (worktreeId, child, checkoutGuard) =>
        this.removeManagedWorktree(`id:${worktreeId}`, {
          ...removalOptions,
          resolvedTarget: {
            ...worktreeRemovalTargetFromKnownCheckout(
              store,
              { id: worktreeId, repoId: target.repoId, path: child.path },
              target.owner,
              hostId ?? LOCAL_EXECUTION_HOST_ID
            ),
            ...(checkoutGuard ? { checkoutGuard } : {})
          },
          waitForBackgroundRemoval: true
        }),
      removeTarget: () =>
        this.removeManagedWorktree(worktreeSelector, { ...options, resolvedTarget: target })
    })
  }
}
