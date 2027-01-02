import { readGitConfigSnapshot } from '#shared/git/commands/git-config-snapshot-runner'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { validateGitPushTarget } from '../../git/remotes/push-target-validation'
import { configureCreatedWorktreePushTargetWithExec } from '../../git/remotes/worktree-push-target-setup'
import { addSparseWorktree } from '../../git/worktrees/creation/worktree-sparse-add'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { gitConfigWrite } from '../../git/worktrees/creation/worktree-config-write'
import type { WorktreeCheckoutProgressListener } from '../../git/worktrees/creation/worktree-checkout-progress'
import type {
  AddWorktreeOptions,
  AddWorktreeResult,
  VerifiedWorktreeBase
} from '../../git/worktrees/worktree-operation-options'
import { resolveCreatedWorktree } from './created-worktree-reconciliation'
import {
  runOrcaWorktreeMutation,
  WORKTREE_CREATE_MUTATION_MAX_HOLD_MS
} from '../catalog/orca-worktree-mutation-echo'
import type { RemoteTrackingBase } from '../../runtime/repositories/runtime-remote-fetch-controller'
import type { Repo } from '#shared/repository/repo-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { CreateWorktreeArgs } from '#shared/worktree/create-types'
import type { GitPushTarget, GitWorktreeInfo } from '#shared/worktree/types'
import {
  failedWorktreeCreationNeedsRetirement,
  retireGeneratedWorktreeName
} from '../removal/retirement/worktree-name-retirement'
import {
  consumePreparedWorktreeCreate,
  type PreparationRearmHolder
} from './preparation/worktree-create-preparation'
import type { WorktreeCreateTimingRecorder } from './worktree-create-timing'
import { exactNameLateCollision } from './worktree-create-exact-name'
import { resolveWorktreeCreateTargetPaths } from './worktree-create-in-flight'

export type LocalWorktreeCheckoutArgs = {
  repo: Repo
  store: Parameters<typeof retireGeneratedWorktreeName>[0]
  settings: Pick<
    GlobalSettings,
    'workspaceDir' | 'nestWorkspaces' | 'refreshLocalBaseRefOnWorktreeCreate'
  > &
    Partial<Pick<GlobalSettings, 'localBaseRefSuggestionDismissed'>>
  workspaceRoot: string
  /** Name resolution saw this path absent and claimed it. */
  worktreePath: string
  branchName: string
  branchIntent: CreateWorktreeArgs['branchIntent']
  checkoutExistingBranch: boolean
  baseBranch: string
  remoteTrackingBase: RemoteTrackingBase | null
  verifiedBase: VerifiedWorktreeBase | undefined
  sparseDirectories: string[]
  pushTarget: GitPushTarget | undefined
  generatedNameToRetire: string | undefined
  gitOptions: LocalGitExecOptions
  onCheckoutProgress: WorktreeCheckoutProgressListener | undefined
  allowPreparedCheckout: boolean
  pathExists: (path: string) => Promise<boolean>
  /** Only assigned here: its reset --hard must wait until the caller's whole create settles. */
  rearm: PreparationRearmHolder
  timing: WorktreeCreateTimingRecorder
}

export type LocalWorktreeCheckout = {
  addResult: AddWorktreeResult
  configuredPushTarget: GitPushTarget | undefined
  created: GitWorktreeInfo
  worktrees: readonly GitWorktreeInfo[]
  listingComplete: boolean
}

/** Add the Git worktree at the settled name and base, then resolve what Git registered. */
export async function addLocalWorktreeCheckout(
  args: LocalWorktreeCheckoutArgs
): Promise<LocalWorktreeCheckout> {
  const { repo, worktreePath, branchName, generatedNameToRetire, gitOptions, timing } = args
  const retireGeneratedName = async (): Promise<void> => {
    if (generatedNameToRetire) {
      await retireGeneratedWorktreeName(args.store, repo, args.settings, generatedNameToRetire)
    }
  }
  const targetPaths = await resolveWorktreeCreateTargetPaths(worktreePath, gitOptions)
  let addResult: AddWorktreeResult
  try {
    // The mutation's trailing invalidation drops scans started before the new worktree appeared.
    addResult = await runOrcaWorktreeMutation(
      repo.id,
      () => timing.time('git_worktree_add', () => runWorktreeAdd(args)),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths }
    )
  } catch (error) {
    if (failedWorktreeCreationNeedsRetirement(error)) {
      await retireGeneratedName()
    }
    throw args.branchIntent === 'create-exact'
      ? await exactNameLateCollision(error, {
          branchName,
          worktreePath,
          pathExists: args.pathExists
        })
      : error
  }
  // Retire the generated name before fallible metadata work can leave a real workspace name reusable.
  await retireGeneratedName()

  // Upstream assignment needs an existing remote; fork remotes materialize at first push/pull/fetch (#17828).
  const configuredPushTarget =
    args.pushTarget && !args.pushTarget.remoteUrl
      ? await configureCreatedWorktreePushTargetWithExec(
          (gitArgs, cwd) => gitExecFileAsync(gitArgs, { cwd, ...gitOptions }),
          worktreePath,
          branchName,
          args.pushTarget
        )
      : args.pushTarget
  await trackForkByUrl(worktreePath, branchName, args.pushTarget, gitOptions)
  const { created, worktrees, listingComplete } = await timing.time('list_created_worktree', () =>
    resolveCreatedWorktree(repo.path, worktreePath, branchName, gitOptions)
  )
  if (listingComplete) {
    timing.recordWorktreeCount(worktrees.length)
  }
  return { addResult, configuredPushTarget, created, worktrees, listingComplete }
}

/** Setup replaces the URL once it adds the fork's remote; until then a plain push would create the branch on origin. */
async function trackForkByUrl(
  worktreePath: string,
  branchName: string,
  pushTarget: GitPushTarget | undefined,
  gitOptions: LocalGitExecOptions
): Promise<void> {
  if (!pushTarget?.remoteUrl) {
    return
  }
  try {
    await validateGitPushTarget(worktreePath, pushTarget, gitOptions)
    const config = await readGitConfigSnapshot((gitArgs) =>
      gitExecFileAsync(gitArgs, { cwd: worktreePath, ...gitOptions })
    )
    // With a push remote set, naming the fork here would make Git push to that remote even where it refuses now.
    if (config.has('remote.pushdefault') || config.has(`branch.${branchName}.pushremote`)) {
      return
    }
    const upstreamRemote = config.get(`branch.${branchName}.remote`)?.at(-1)
    // A reused branch may already track another named remote, where a plain push works today.
    if (upstreamRemote !== 'origin' && config.has(`remote.${upstreamRemote}.url`)) {
      return
    }
    // `remote` goes first: with only `merge`, Git would still push to origin.
    for (const [key, value] of [
      ['remote', pushTarget.remoteUrl],
      ['merge', `refs/heads/${pushTarget.branchName}`]
    ]) {
      await gitConfigWrite(
        ['config', '--local', '--replace-all', `branch.${branchName}.${key}`, value],
        worktreePath,
        gitOptions
      )
    }
  } catch (error) {
    console.warn(`[worktrees] failed to track the fork of ${branchName} in ${worktreePath}`, error)
  }
}

async function runWorktreeAdd(args: LocalWorktreeCheckoutArgs): Promise<AddWorktreeResult> {
  const {
    repo,
    worktreePath,
    branchName,
    branchIntent,
    checkoutExistingBranch,
    baseBranch,
    sparseDirectories,
    timing
  } = args
  const refreshLocalBaseRef = args.settings.refreshLocalBaseRefOnWorktreeCreate
  const suggestLocalBaseRefUpdate =
    !refreshLocalBaseRef &&
    !args.settings.localBaseRefSuggestionDismissed &&
    Boolean(args.remoteTrackingBase)
  const preparedOptions: AddWorktreeOptions = {
    ...(args.remoteTrackingBase ? { remoteTrackingBase: args.remoteTrackingBase } : {}),
    ...(suggestLocalBaseRefUpdate ? { suggestLocalBaseRefUpdate } : {}),
    ...args.gitOptions,
    ...(args.onCheckoutProgress ? { onCheckoutProgress: args.onCheckoutProgress } : {})
  }
  const sparse = sparseDirectories.length > 0
  // Exact mode skips prepared checkouts so the final write is a non-forcing `worktree add -b`.
  if (
    args.allowPreparedCheckout &&
    !sparse &&
    !checkoutExistingBranch &&
    branchIntent !== 'open-existing-v2' &&
    branchIntent !== 'create-exact'
  ) {
    const prepared = await consumePreparedWorktreeCreate({
      repoPath: repo.path,
      workspaceRoot: args.workspaceRoot,
      worktreePath,
      branch: branchName,
      baseBranch,
      refreshLocalBaseRef,
      options: preparedOptions,
      timing
    })
    if (prepared.rearm) {
      args.rearm.fire = prepared.rearm
    }
    if (prepared.status === 'hit') {
      return prepared.result
    }
  } else {
    timing.recordPreparedCheckout({
      status: 'miss',
      reason: sparse ? 'sparse_checkout' : 'checkout_existing_branch'
    })
  }
  const addOptions: AddWorktreeOptions = {
    ...preparedOptions,
    pathProvenAbsent: true,
    ...(args.verifiedBase ? { verifiedBase: args.verifiedBase } : {}),
    ...(checkoutExistingBranch ? { checkoutExistingBranch } : {}),
    ...(branchIntent === 'open-existing-v2' && !checkoutExistingBranch
      ? { trackRemoteBranch: true }
      : {})
  }
  return sparse
    ? addSparseWorktree(
        repo.path,
        worktreePath,
        branchName,
        sparseDirectories,
        baseBranch,
        refreshLocalBaseRef,
        addOptions
      )
    : addWorktree(
        repo.path,
        worktreePath,
        branchName,
        baseBranch,
        refreshLocalBaseRef,
        false,
        addOptions
      )
}
