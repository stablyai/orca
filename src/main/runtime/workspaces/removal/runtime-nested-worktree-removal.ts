import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { Repo } from '#shared/repository/repo-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import type { NestedWorktreeRemovalApproval } from '#shared/worktree/removal/nested-removal'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { composeWorktreeId } from '#shared/worktree/id'
import { isFolderRepo } from '#shared/repository/repo-kind'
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
import type { ResolveWorktreeRemovalTargetOptions } from './runtime-worktree-removal-target'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

async function listRuntimeRemovalWorktrees(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  hostId: ExecutionHostId | undefined
): Promise<{
  repo: Repo
  repoPath: string
  route: WorktreeRemovalRoute
  worktrees: GitWorktreeInfo[]
}> {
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
  const { registeredWorktrees } = await listWorktreesOnRemovalRoute(
    route,
    owner.repo,
    store,
    target.path
  )
  return { repo: owner.repo, repoPath: owner.repo.path, route, worktrees: registeredWorktrees }
}

/** Lists what deleting the target would take with it: nested worktrees deepest-first, then the target. */
async function previewRuntimeNestedWorktreeRemovalWithRepo(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  hostId: ExecutionHostId | undefined
): Promise<{ repo: Repo; plan: GitWorktreeInfo[] }> {
  const [
    { repo, repoPath, route, worktrees },
    { getNestedWorktreeRemovalPlan },
    { resolveWorktreeRemovalHome },
    { assertNoOtherProjectInsideWorktree }
  ] = await Promise.all([
    listRuntimeRemovalWorktrees(store, target, hostId),
    import('../../../workspaces/removal/nested-worktree-removal-plan'),
    import('../../../workspaces/removal/worktree-removal-execution-host-route'),
    import('../../../workspaces/removal/other-project-inside-worktree')
  ])
  await assertNoOtherProjectInsideWorktree(store, target.repoId, target.path)
  return {
    repo,
    plan: getNestedWorktreeRemovalPlan({
      repoPath,
      worktreePath: target.path,
      worktrees,
      home: resolveWorktreeRemovalHome(route)
    })
  }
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
  notifyWorktrees: (repoId: string) => void
  assertNoLiveChildWorker: (ids: readonly string[], hostId: ExecutionHostId | undefined) => void
  removeChild: (
    worktreeId: string,
    child: GitWorktreeInfo,
    checkoutGuard?: AcceptedCheckoutGuard
  ) => Promise<RemoveWorktreeResult>
  removeTarget: (reviewed?: GitWorktreeInfo) => Promise<RemoveWorktreeResult & { warning?: string }>
}): Promise<RemoveWorktreeResult & { warning?: string }> {
  if (!args.force) {
    throw new Error('Deleting nested worktrees requires an explicit confirmation.')
  }
  await args.target.checkoutGuard?.verify()
  const [
    { repo: listedRepo, plan: listed },
    {
      assertNestedWorktreeRemovalApproval,
      removeNestedWorktreePlanChildren,
      withNestedBranchContext,
      withReviewedCheckoutIds
    },
    { assertShownCheckout },
    { getWorktreeRemovalGitOptions }
  ] = await Promise.all([
    previewRuntimeNestedWorktreeRemovalWithRepo(args.store, args.target, args.hostId),
    import('../../../workspaces/removal/nested-worktree-removal-plan'),
    import('../../../workspaces/removal/shown-checkout'),
    import('../../../workspaces/removal/worktree-removal-git-options')
  ])
  assertNestedWorktreeRemovalApproval(listed, args.approved)
  const plan = withReviewedCheckoutIds(listed, args.approved)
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
  const refreshList = () => args.notifyWorktrees(args.target.repoId)
  for (const entry of plan) {
    await assertShownCheckout(
      listedRepo.path,
      entry.path,
      entry.checkoutId,
      getWorktreeRemovalGitOptions(args.store, listedRepo, entry.path),
      refreshList
    )
  }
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
    return children
  }
  try {
    const parentCheckout = plan.at(-1)
    if (parentCheckout) {
      await assertRuntimeCheckoutUnchanged(args.store, args.target, args.hostId, parentCheckout)
    }
    const result = await args.removeTarget(parentCheckout)
    return { ...result, ...children }
  } catch (error) {
    throw withNestedBranchContext(error, children)
  }
}

type RuntimeNestedWorktreeRemovalHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getTerminalHandles(ptyId: string): readonly string[]
  getHandleRecords(): ReadonlyMap<string, { readonly ptyId: string | null }>
  getOrchestrationDb(): OrchestrationDb | null
  resolveRemovalTarget(
    selector: string,
    requiredHostId?: ExecutionHostId,
    options?: ResolveWorktreeRemovalTargetOptions
  ): Promise<RuntimeWorktreeRemovalTarget>
  removeManagedWorktree(
    selector: string,
    options: RemoveManagedWorktreeOptions
  ): Promise<RemoveWorktreeResult & { warning?: string }>
  notifyWorktrees(repoId: string): void
}

/** Removes a worktree together with the worktrees nested inside it, once the caller approved the list. */
export class RuntimeNestedWorktreeRemoval {
  constructor(private readonly host: RuntimeNestedWorktreeRemovalHost) {}

  assertNoLiveChildWorker(targetIds: string | readonly string[], hostId?: ExecutionHostId): void {
    assertNoLiveChildWorkerForRuntime(
      this.host.getStore(),
      this.host.getPtys().values(),
      (ptyId) => this.host.getTerminalHandles(ptyId),
      this.host.getHandleRecords(),
      () => this.host.getOrchestrationDb(),
      targetIds,
      hostId
    )
  }

  async preview(worktreeSelector: string, hostId?: string): Promise<GitWorktreeInfo[]> {
    const cleanupHostId = parseExecutionHostId(hostId)?.id
    const target = await this.host.resolveRemovalTarget(worktreeSelector, cleanupHostId, {
      skipCheckoutGuard: true
    })
    return (
      await previewRuntimeNestedWorktreeRemovalWithRepo(
        this.host.requireStore(),
        target,
        cleanupHostId
      )
    ).plan
  }

  async remove(
    worktreeSelector: string,
    approved: readonly NestedWorktreeRemovalApproval[],
    options: RemoveManagedWorktreeOptions = {}
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const { resolvedTarget, ...removalOptions } = options
    const cleanupHostId = parseExecutionHostId(options.hostId)?.id
    const target =
      resolvedTarget ?? (await this.host.resolveRemovalTarget(worktreeSelector, cleanupHostId))
    const hostId = worktreeRemovalTargetHost(target, cleanupHostId)
    const store = this.host.requireStore()
    return removeRuntimeApprovedNestedWorktrees({
      store,
      target,
      hostId,
      approved,
      force: options.force === true,
      notifyWorktrees: (repoId) => this.host.notifyWorktrees(repoId),
      assertNoLiveChildWorker: (ids, targetHostId) =>
        this.assertNoLiveChildWorker(ids, targetHostId),
      // The parent's nested-worktree guard re-lists, so each child must be gone before the next step.
      removeChild: (worktreeId, child, checkoutGuard) =>
        this.host.removeManagedWorktree(`id:${worktreeId}`, {
          ...removalOptions,
          shownCheckoutId: child.checkoutId,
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
      removeTarget: (reviewed) =>
        this.host.removeManagedWorktree(worktreeSelector, {
          ...options,
          shownCheckoutId: reviewed?.checkoutId,
          resolvedTarget: target
        })
    })
  }
}
