import path from 'node:path'
import { worktreeCreateGit } from '../../../git/worktrees/creation/worktree-create-git-executor'
import { localBranchExists } from '../../../git/worktrees/removal/worktree-branch-removal'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  hasGitCompanion,
  resolveProjectPrimaryMembersForWorktree,
  type ProjectMultiMemberWorktreePlan
} from '../task-folder/project-worktree-companion-members'
import {
  memberBranchRollbackError,
  planExistingMemberBranches
} from '../task-folder/task-folder-existing-branches'
import { resolveTaskFolderForCheckout } from '../task-folder/task-folder-initial-commits'
import { assertTaskFolderGitMembersShareRootFilesystem } from '../task-folder/task-folder-wsl-member-placement'
import { taskFolderAnchorBases } from '../task-folder/task-folder-remote-base'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { shouldRunSetupForCreate } from '../../../workspace-hooks/effective-hook-config'
import { getEffectiveHooksAsync } from '../../../workspace-hooks/hooks'
import type { Repo } from '../../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions,
  getWorktreeCreationMirrorDistro
} from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  readDefaultBaseRefWithLocalGit,
  type LocalGitExecOptions
} from '../../../git/refs/resolution/repo-default-base-ref'

import { resolveLocalGitUsername } from '../../../git/repositories/git-username'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import {
  resolveLocalWorktreeCreateBase,
  type RemoteTrackingBaseProbes
} from '../../../workspaces/creation/local-worktree-create-base'
import type {
  RuntimeManagedWorktreeCreateArgs,
  RuntimeLocalWorktreeCreateCandidate
} from './runtime-managed-worktree-create-types'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import { canCheckoutExistingLocalBranch } from '../../../workspaces/creation/worktree-create-branch'
import { isRefusedWorktreeAdd } from '../../../workspaces/creation/worktree-create-exact-name'
import { resolveRuntimeLocalWorktreeCreateCandidate } from './runtime-local-worktree-create-candidate'
import {
  createRuntimeLocalGitWorktree,
  startRuntimeLocalBaseRefRefresh
} from './runtime-local-git-worktree-create'
import { resolveRuntimeLocalWorktreeCreateBase } from './runtime-local-worktree-create-base'
import { materializeRuntimeLocalWorktree } from './runtime-local-worktree-materialization'
import {
  holdInFlightWorktreeCreate,
  openWorktreeCreatePathClaim,
  type WorktreeCreatePathClaim
} from '../../../workspaces/creation/worktree-create-in-flight'
import { resolveRuntimeSetupDecision } from './runtime-local-worktree-setup'
import { WorktreeCreateSetupChoiceRefusedError } from './worktree-create-setup-choice-refusal'
import type { PreparationRearmHolder } from '../../../workspaces/creation/preparation/worktree-create-preparation'
import {
  localWorktreeCreateExecutionHost,
  type WorktreeCreateTimingRecorder
} from '../../../workspaces/creation/worktree-create-timing'

type RuntimeLocalWorktreeCreateArgs<T> = RemoteTrackingBaseProbes & {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  store: RuntimeStore
  createdWithAgent: RuntimeManagedWorktreeCreateArgs['createdWithAgent']
  hostedReviewExecutionContext?: HostedReviewExecutionOptions
  fetchMissingBase: (baseBranch: string, options?: LocalGitExecOptions) => Promise<void>
  onWorktreeMetadataPersisted: (worktree: Worktree) => T
  rearm: PreparationRearmHolder
  timing: WorktreeCreateTimingRecorder
}

export function createRuntimeLocalManagedWorktree<T>(args: RuntimeLocalWorktreeCreateArgs<T>) {
  const pathClaim = openWorktreeCreatePathClaim()
  return worktreeCreateGit
    .run(() => performRuntimeLocalWorktreeCreate(args, pathClaim))
    .finally(pathClaim.release)
}

/** Rollback keeps a branch it cannot prove unused, such as one a hook committed to. */
async function createEffectMayRemain(args: {
  repoPath: string
  worktreePath: string
  branchName: string
  checkoutExistingBranch: boolean
  gitOptions: LocalGitExecOptions
  companions: ProjectMultiMemberWorktreePlan['companions'] | undefined
}): Promise<boolean> {
  const mayExist = (repoPath: string, gitOptions: LocalGitExecOptions): Promise<boolean> =>
    localBranchExists(repoPath, args.branchName, gitOptions).catch(() => true)
  // Opening a branch has no rollback, and a hook's own text can read as a refused add.
  const primaryMayRemain = args.checkoutExistingBranch
    ? runtimePathExists(args.worktreePath).catch(() => true)
    : mayExist(args.repoPath, args.gitOptions)
  if (await primaryMayRemain) {
    return true
  }
  for (const { kind, sourcePath } of args.companions ?? []) {
    const wslDistro = parseWslUncPath(sourcePath)?.distro
    if (kind === 'git' && (await mayExist(sourcePath, wslDistro ? { wslDistro } : {}))) {
      return true
    }
  }
  return false
}

async function unregisteredCreateError(args: {
  error: unknown
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  candidate: RuntimeLocalWorktreeCreateCandidate
  checkoutAdded: boolean
  checkoutPath: string
  project: ProjectMultiMemberWorktreePlan | null
  gitOptions: LocalGitExecOptions
}): Promise<unknown> {
  const { error, request, repo, candidate, checkoutAdded, project, gitOptions } = args
  const branchError = project?.anchor.existingBranch
    ? await memberBranchRollbackError(project, error, {
        anchorOptions: gitOptions,
        anchorCheckoutPath: args.checkoutPath,
        taskRootPath: project.companions.length ? candidate.worktreePath : undefined
      })
    : undefined
  // A refused add made no checkout, so whatever is at the path belongs to someone else.
  if (
    request.onUnregisteredCheckoutLeft &&
    (checkoutAdded || !isRefusedWorktreeAdd(error)) &&
    ((error instanceof GitCommandTimeoutError && !project?.anchor.existingBranch) ||
      (await runtimePathExists(args.checkoutPath).catch(() => true)))
  ) {
    request.onUnregisteredCheckoutLeft(composeWorktreeId(repo.id, args.checkoutPath))
  } else if (
    request.onUnregisteredBranchLeft &&
    (branchError ||
      (await createEffectMayRemain({
        repoPath: repo.path,
        worktreePath: candidate.worktreePath,
        branchName: candidate.branchName,
        checkoutExistingBranch: candidate.checkoutExistingBranch,
        gitOptions,
        companions: checkoutAdded && !request.memberBranches ? project?.companions : undefined
      })))
  ) {
    request.onUnregisteredBranchLeft()
  }
  return branchError ?? error
}

async function prepareProjectRootBranch(
  request: RuntimeManagedWorktreeCreateArgs,
  plan: ProjectMultiMemberWorktreePlan | null,
  gitOptions: LocalGitExecOptions
): Promise<RuntimeManagedWorktreeCreateArgs> {
  if (!request.memberBranches) {
    return request
  }
  await planExistingMemberBranches(plan, request.memberBranches, gitOptions)
  const branch = plan?.anchor.existingBranch?.name
  if (!branch) {
    throw new Error('Specify an existing branch for the project root.')
  }
  return {
    ...request,
    branchNameOverride: branch,
    branchIntent: 'open-existing-v2',
    baseBranch: `refs/heads/${branch}`
  }
}

async function performRuntimeLocalWorktreeCreate<T>(
  args: RuntimeLocalWorktreeCreateArgs<T>,
  pathClaim: WorktreeCreatePathClaim
) {
  const { repo, store, request: input } = args
  const hostSettings = store.getSettings()
  // Carry layout choice through name retirement and metadata, not just path creation.
  const settings = {
    ...hostSettings,
    nestWorkspaces: input.nestWorkspaces ?? hostSettings.nestWorkspaces,
    // Paired desktops own this toggle in their profiles, not the host's.
    refreshLocalBaseRefOnWorktreeCreate:
      input.refreshLocalBaseRefOnWorktreeCreate ?? hostSettings.refreshLocalBaseRefOnWorktreeCreate,
    localBaseRefSuggestionDismissed:
      input.localBaseRefSuggestionDismissed ?? hostSettings.localBaseRefSuggestionDismissed
  }
  const mirrorDistro = getWorktreeCreationMirrorDistro(store, repo)
  const pathSettings = getWorktreePathSettings(repo, settings, mirrorDistro)
  const gitExecOptions = getLocalProjectGitExecOptions(store, repo)
  const worktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  args.timing.recordExecutionHost(localWorktreeCreateExecutionHost(gitExecOptions))
  // Resolve ask setup before Git work; checking after add formerly orphaned refused worktrees.
  if ((await getEffectiveHooksAsync(repo))?.scripts.setup) {
    try {
      shouldRunSetupForCreate(repo, resolveRuntimeSetupDecision(input))
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Setup decision required for this repository'
      ) {
        throw new WorktreeCreateSetupChoiceRefusedError(error.message, { cause: error })
      }
      throw error
    }
  }
  const anchorMemberPlan = resolveProjectPrimaryMembersForWorktree(store, repo, input)
  assertTaskFolderGitMembersShareRootFilesystem(
    anchorMemberPlan,
    () => computeWorkspaceRoot(repo.path, pathSettings),
    gitExecOptions.wslDistro
  )
  const request = await prepareProjectRootBranch(input, anchorMemberPlan, worktreeGitOptions)
  // Overlap independent username/base reads to remove one serial Git/config round trip.
  const usernamePromise =
    !request.branchNameOverride && settings.branchPrefix === 'git-username'
      ? resolveLocalGitUsername(repo, store)
      : Promise.resolve('')
  const chosenBasePromise = taskFolderAnchorBases(
    repo.path,
    anchorMemberPlan?.anchor,
    request,
    worktreeGitOptions
  ).then(({ anchorOverrideBase, anchorDefaultBase }) =>
    resolveLocalWorktreeCreateBase({
      repoPath: repo.path,
      requestedBaseBranch: anchorOverrideBase ?? request.baseBranch,
      repoWorktreeBaseRef: anchorDefaultBase ?? repo.worktreeBaseRef,
      resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit(gitExecOptions),
      explicitBaseHint: 'pass an explicit --base-branch',
      gitOptions: worktreeGitOptions,
      probes: args
    })
  )
  const [username, chosenBase] = await Promise.all([usernamePromise, chosenBasePromise])
  if (!chosenBase) {
    throw new Error(
      'Could not resolve a default base ref for this repo. Pass an explicit --base-branch and try again.'
    )
  }
  const { baseBranch, trackingBase, refreshResult } = chosenBase
  const base = await resolveRuntimeLocalWorktreeCreateBase({
    repoPath: repo.path,
    baseBranch,
    localWorktreeGitOptions: worktreeGitOptions,
    allowLocalBaseFallback: request.allowLocalBaseFallback === true,
    preprobed: trackingBase ? { remoteTrackingBase: trackingBase } : undefined,
    resolveRemoteTrackingBase: args.resolveRemoteTrackingBase,
    hasRemoteTrackingRef: args.hasRemoteTrackingRef,
    refreshRemoteTrackingBase: args.getOrStartRemoteTrackingBaseRefresh,
    fetchMissingBase: args.fetchMissingBase,
    timing: args.timing
  })
  const baseRefRefresh = startRuntimeLocalBaseRefRefresh({
    repoPath: repo.path,
    base,
    refreshResult,
    allowLocalBaseFallback: request.allowLocalBaseFallback === true,
    localWorktreeGitOptions: worktreeGitOptions,
    hasRemoteTrackingRef: args.hasRemoteTrackingRef,
    refreshRemoteTrackingBase: args.getOrStartRemoteTrackingBaseRefresh,
    fetchMissingBase: args.fetchMissingBase,
    timing: args.timing
  })
  const resolveCandidate = () =>
    args.timing.time('resolve_name', () =>
      resolveRuntimeLocalWorktreeCreateCandidate({
        request,
        repo,
        settings,
        worktreePathSettings: pathSettings,
        workspaceRoot: computeWorkspaceRoot(repo.path, pathSettings),
        username,
        hasGitCompanion: hasGitCompanion(anchorMemberPlan),
        store,
        baseBranch: base.remoteTrackingBase ? base.remoteTrackingBase.ref : base.baseBranch,
        remoteTrackingBase: base.remoteTrackingBase,
        localWorktreeGitOptions: worktreeGitOptions,
        hostedReviewExecutionContext: args.hostedReviewExecutionContext,
        pathClaim
      })
    )
  const hadTrackingBaseBeforeRefresh = base.remoteTrackingBase !== null
  let candidate = await resolveCandidate()
  await baseRefRefresh.finish(candidate.checkoutExistingBranch, {
    skipRequiredBaseSettlement:
      request.branchIntent === 'open-existing-v2' && candidate.checkoutExistingBranch
  })
  const settledNamingBase = base.remoteTrackingBase ? base.remoteTrackingBase.ref : base.baseBranch
  if (
    hadTrackingBaseBeforeRefresh &&
    request.branchIntent !== 'open-existing-v2' &&
    candidate.checkoutExistingBranch &&
    !(await canCheckoutExistingLocalBranch(
      repo.path,
      candidate.branchName,
      settledNamingBase,
      worktreeGitOptions
    ))
  ) {
    // Re-run naming against the settled exact base so implicit branch reuse never opens a branch at the wrong commit.
    pathClaim.release()
    candidate = await resolveCandidate()
  }
  const multiMemberPlan = request.memberBranches
    ? anchorMemberPlan?.companions.length
      ? anchorMemberPlan
      : null
    : await resolveTaskFolderForCheckout(store, repo, request)
  const taskFolderRootPath = multiMemberPlan ? candidate.worktreePath : undefined
  const effectiveWorktreePath =
    multiMemberPlan && taskFolderRootPath
      ? path.join(taskFolderRootPath, multiMemberPlan.anchor.segment)
      : candidate.worktreePath
  const releaseInFlightHold = await holdInFlightWorktreeCreate(
    repo.id,
    effectiveWorktreePath,
    worktreeGitOptions
  )
  let checkoutAdded = false
  let registered = false
  try {
    const git = await createRuntimeLocalGitWorktree({
      request,
      taskFolderRootPath,
      repo,
      store,
      settings,
      base,
      workspaceRoot: computeWorkspaceRoot(repo.path, pathSettings),
      branchName: candidate.branchName,
      worktreePath: effectiveWorktreePath,
      effectiveSanitizedName: candidate.effectiveSanitizedName,
      checkoutExistingBranch: candidate.checkoutExistingBranch,
      gitOptions: worktreeGitOptions,
      baseRefRefresh,
      rearm: args.rearm,
      timing: args.timing
    })
    checkoutAdded = true
    const materialized = await materializeRuntimeLocalWorktree({
      request,
      repo,
      store,
      settings,
      created: git.created,
      remoteTrackingBase: base.remoteTrackingBase,
      sparseDirectories: git.sparseDirectories,
      configuredPushTarget: git.configuredPushTarget,
      checkoutExistingBranch: candidate.checkoutExistingBranch,
      baseBranch: base.baseBranch,
      branchName: candidate.branchName,
      effectiveRequestedName: candidate.effectiveRequestedName,
      requestedDisplayName: candidate.requestedDisplayName,
      displayNameKind: candidate.displayNameKind,
      effectiveSanitizedName: candidate.effectiveSanitizedName,
      effectiveCreatedWithAgent: args.createdWithAgent,
      localWorktreeGitOptions: worktreeGitOptions,
      multiMemberPlan,
      taskFolderRootPath,
      onMetadataPersisted: (worktree) => {
        releaseInFlightHold()
        registered = true
        return args.onWorktreeMetadataPersisted(worktree)
      },
      timing: args.timing
    })
    const staleBaseWarning = [git.staleBase?.message, materialized.staleBaseWarning]
      .filter(Boolean)
      .join(' ')
    return {
      ...materialized,
      worktreePath: effectiveWorktreePath,
      created: git.created,
      addResult: git.addResult,
      ...(staleBaseWarning ? { staleBaseWarning } : {}),
      ...(git.staleBase ? { staleBase: git.staleBase } : {}),
      ...(base.baseFallback ? { baseFallback: base.baseFallback } : {})
    }
  } catch (error) {
    if (registered) {
      throw error
    }
    throw await unregisteredCreateError({
      error,
      request,
      repo,
      candidate,
      checkoutAdded,
      checkoutPath: effectiveWorktreePath,
      gitOptions: worktreeGitOptions,
      project: request.memberBranches ? anchorMemberPlan : multiMemberPlan
    })
  } finally {
    releaseInFlightHold()
  }
}
