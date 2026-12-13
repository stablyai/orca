import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import { runOrcaWorktreeMutation } from '../../../ipc/worktrees/listing/orca-worktree-mutation-echo'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveCreatedWorktree } from '../../../ipc/worktrees/creation/created-worktree-reconciliation'
import { normalizeSparseDirectories } from '../../../ipc/repos/sparse-checkout-directories'
import { configureCreatedWorktreePushTarget } from '../../../ipc/worktrees/worktree-remote'
import { addSparseWorktree } from '../../../git/worktrees/creation/worktree-sparse-add'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import type {
  AddWorktreeOptions,
  AddWorktreeResult
} from '../../../git/worktrees/worktree-operation-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import { localWorktreeCreateApproval } from './runtime-local-worktree-create-approval'
import type {
  RuntimeLocalBaseRefRefresh,
  RuntimeLocalWorktreeCreateBase
} from './runtime-local-worktree-create-base'
import { isGeneratedWorktreeCreateName } from '../../../../shared/new-workspace/worktree-create-retry-policy'
import {
  consumePreparedWorktreeCreate,
  type PreparationRearmHolder
} from '../../../workspaces/creation/preparation/worktree-create-preparation'
import {
  failedWorktreeCreationNeedsRetirement,
  retireGeneratedWorktreeName
} from '../../../workspaces/removal/retirement/worktree-name-retirement'
import type { WorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import { exactNameLateCollision } from '../../../workspaces/creation/worktree-create-exact-name'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'

export async function createRuntimeLocalGitWorktree(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  store: RuntimeStore
  settings: {
    workspaceDir: string
    nestWorkspaces: boolean
    refreshLocalBaseRefOnWorktreeCreate: boolean
    localBaseRefSuggestionDismissed?: boolean
  }
  base: RuntimeLocalWorktreeCreateBase
  workspaceRoot: string
  branchName: string
  worktreePath: string
  effectiveSanitizedName?: string
  checkoutExistingBranch: boolean
  localWorktreeGitOptions: LocalGitExecOptions
  baseRefRefresh: RuntimeLocalBaseRefRefresh
  rearm: PreparationRearmHolder
  timing: WorktreeCreateTimingRecorder
}): Promise<{
  sparseDirectories: string[]
  configuredPushTarget?: GitPushTarget
  created: GitWorktreeInfo
  addResult: AddWorktreeResult
  staleBaseWarning?: string
}> {
  const staleBaseWarning = await args.baseRefRefresh.finish(args.checkoutExistingBranch, {
    skipRequiredBaseSettlement:
      args.request.branchIntent === 'open-existing-v2' && args.checkoutExistingBranch
  })
  const { baseBranch, remoteTrackingBase } = args.base
  const sparseDirectories = args.request.sparseCheckout
    ? normalizeSparseDirectories(args.request.sparseCheckout.directories)
    : []
  if (args.request.sparseCheckout && sparseDirectories.length === 0) {
    throw new Error('Sparse checkout requires at least one repo-relative directory.')
  }
  // Defer fork remote add/fetch and redundant same-repo fetch until push/pull/fetch/fast-forward; persist metadata unchanged (#17828).
  const preparedPushTarget = args.request.pushTarget
  const suggestLocalBaseRefUpdate =
    !args.settings.refreshLocalBaseRefOnWorktreeCreate &&
    !args.settings.localBaseRefSuggestionDismissed &&
    Boolean(remoteTrackingBase)
  const remoteOption = remoteTrackingBase ? { remoteTrackingBase } : undefined
  const preparedWorktreeOptions: AddWorktreeOptions = {
    ...remoteOption,
    ...(suggestLocalBaseRefUpdate ? { suggestLocalBaseRefUpdate } : {}),
    ...args.localWorktreeGitOptions
  }
  const approval = localWorktreeCreateApproval(args.request, args.localWorktreeGitOptions)
  const addOptions: AddWorktreeOptions = {
    ...preparedWorktreeOptions,
    ...approval.gatedOptions,
    // Name resolution only picks a path that does not exist and claims it.
    pathProvenAbsent: true,
    ...(args.base.verifiedBase ? { verifiedBase: args.base.verifiedBase } : {}),
    ...(args.checkoutExistingBranch ? { checkoutExistingBranch: true } : {}),
    ...(args.request.branchIntent === 'open-existing-v2' && !args.checkoutExistingBranch
      ? { trackRemoteBranch: true }
      : {})
  }
  const shouldRetireGeneratedName =
    args.request.nameWasGenerated === true &&
    Boolean(args.effectiveSanitizedName) &&
    isGeneratedWorktreeCreateName(args.effectiveSanitizedName!)
  const exactName = args.request.branchIntent === 'create-exact'
  // The plugin hook, naming and the base refresh above all awaited: asked again where the write starts.
  approval.assertApproved()
  let addResult: AddWorktreeResult
  try {
    // The mutation's trailing invalidation drops scans started before the new worktree appeared.
    addResult = await runOrcaWorktreeMutation(args.repo.id, () =>
      args.timing.time('git_worktree_add', async () => {
        // Exact mode skips prepared checkouts so the final write is a non-forcing `worktree add -b`.
        if (
          sparseDirectories.length > 0 ||
          args.checkoutExistingBranch ||
          args.request.branchIntent === 'open-existing-v2' ||
          exactName
        ) {
          args.timing.recordPreparedCheckout({
            status: 'miss',
            reason: sparseDirectories.length > 0 ? 'sparse_checkout' : 'checkout_existing_branch'
          })
        } else {
          const preparedAttempt = await consumePreparedWorktreeCreate({
            repoPath: args.repo.path,
            workspaceRoot: args.workspaceRoot,
            worktreePath: args.worktreePath,
            branch: args.branchName,
            baseBranch,
            refreshLocalBaseRef: args.settings.refreshLocalBaseRefOnWorktreeCreate,
            options: preparedWorktreeOptions,
            beforeAdoption: approval.assertApproved,
            timing: args.timing
          })
          if (preparedAttempt.status === 'hit') {
            // Return rearm unstarted: reset --hard must wait until materialization and terminal startup finish.
            args.rearm.fire = preparedAttempt.rearm
            return preparedAttempt.result
          }
          if (preparedAttempt.rearm) {
            args.rearm.fire = preparedAttempt.rearm
          }
          // Its wait was the last one before the plain add.
          approval.assertApproved()
        }
        if (sparseDirectories.length > 0) {
          return (
            (await addSparseWorktree(
              args.repo.path,
              args.worktreePath,
              args.branchName,
              sparseDirectories,
              baseBranch,
              args.settings.refreshLocalBaseRefOnWorktreeCreate,
              addOptions
            )) ?? {}
          )
        }
        return (
          (await addWorktree(
            args.repo.path,
            args.worktreePath,
            args.branchName,
            baseBranch,
            args.settings.refreshLocalBaseRefOnWorktreeCreate,
            false,
            addOptions
          )) ?? {}
        )
      })
    )
  } catch (error) {
    if (shouldRetireGeneratedName && failedWorktreeCreationNeedsRetirement(error)) {
      await retireGeneratedWorktreeName(
        args.store as Parameters<typeof retireGeneratedWorktreeName>[0],
        args.repo,
        args.settings,
        args.effectiveSanitizedName!
      )
    }
    throw exactName
      ? await exactNameLateCollision(error, {
          branchName: args.branchName,
          worktreePath: args.worktreePath,
          pathExists: runtimePathExists
        })
      : error
  }
  if (shouldRetireGeneratedName) {
    await retireGeneratedWorktreeName(
      args.store as Parameters<typeof retireGeneratedWorktreeName>[0],
      args.repo,
      args.settings,
      args.effectiveSanitizedName!
    )
  }
  // Set upstream only for existing same-repo remotes; deferred fork remotes materialize at first push/pull/fetch.
  const configuredPushTarget =
    preparedPushTarget && !preparedPushTarget.remoteUrl
      ? await configureCreatedWorktreePushTarget(
          args.worktreePath,
          args.branchName,
          preparedPushTarget,
          args.localWorktreeGitOptions
        )
      : preparedPushTarget
  const { created, worktrees, listingComplete } = await args.timing.time(
    'list_created_worktree',
    () =>
      resolveCreatedWorktree(
        args.repo.path,
        args.worktreePath,
        args.branchName,
        args.localWorktreeGitOptions
      )
  )
  if (listingComplete) {
    args.timing.recordWorktreeCount(worktrees.length)
  }
  return {
    sparseDirectories,
    ...(configuredPushTarget ? { configuredPushTarget } : {}),
    created,
    addResult,
    ...(staleBaseWarning ? { staleBaseWarning } : {})
  }
}
