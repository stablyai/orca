import path from 'node:path'
import { worktreeCreateGit } from '../../../git/worktrees/creation/worktree-create-git-executor'
import { resolveProjectPrimaryMembersForWorktree } from '../task-folder/project-worktree-companion-members'
import { assertTaskFolderGitMembersShareRootFilesystem } from '../task-folder/task-folder-wsl-member-placement'
import { taskFolderAnchorBases } from '../task-folder/task-folder-git'
import { shouldRunSetupForCreate } from '../../../workspace-hooks/effective-hook-config'
import { getEffectiveHooksAsync } from '../../../workspace-hooks/hooks'
import type { Repo } from '../../../../shared/repository/repo-types'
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
} from '../../../ipc/worktrees/paths/worktree-logic'
import { resolveWorktreeCreateBase } from '../../../workspaces/creation/worktree-create-base'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../../repositories/runtime-remote-fetch-controller'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import {
  hasLocalWorktreeBaseRef,
  isTrackingCandidateFallbackUsable
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import { canCheckoutExistingLocalBranch } from './runtime-worktree-create-git'
import type { LocalBaseRefDriftWarning } from '../../../../shared/worktree/base-refs/base-ref-drift-types'
import { getLocalBaseRefDriftWarningForWorktreeCreate } from '../../../git/worktrees/creation/worktree-base-drift-warning'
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

type RuntimeLocalWorktreeCreateArgs<T> = {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  store: RuntimeStore
  createdWithAgent: RuntimeManagedWorktreeCreateArgs['createdWithAgent']
  hostedReviewExecutionContext?: HostedReviewExecutionOptions
  resolveRemoteTrackingBase: (
    path: string,
    base: string,
    options?: LocalGitExecOptions
  ) => Promise<RemoteTrackingBase | null>
  hasRemoteTrackingRef: (
    path: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<boolean>
  refreshRemoteTrackingBase: (
    path: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<RemoteFetchResult>
  fetchRemote: (path: string, remote: string, options?: LocalGitExecOptions) => Promise<void>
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

async function performRuntimeLocalWorktreeCreate<T>(
  args: RuntimeLocalWorktreeCreateArgs<T>,
  pathClaim: WorktreeCreatePathClaim
) {
  const { request, repo, store } = args
  const hostSettings = store.getSettings()
  // Carry layout choice through name retirement and metadata, not just path creation.
  const settings = {
    ...hostSettings,
    nestWorkspaces: request.nestWorkspaces ?? hostSettings.nestWorkspaces,
    // Paired desktops own this toggle in their profiles, not the host's.
    refreshLocalBaseRefOnWorktreeCreate:
      request.refreshLocalBaseRefOnWorktreeCreate ??
      hostSettings.refreshLocalBaseRefOnWorktreeCreate,
    localBaseRefSuggestionDismissed:
      request.localBaseRefSuggestionDismissed ?? hostSettings.localBaseRefSuggestionDismissed
  }
  const mirrorDistro = getWorktreeCreationMirrorDistro(store, repo)
  const pathSettings = getWorktreePathSettings(repo, settings, mirrorDistro)
  const gitExecOptions = getLocalProjectGitExecOptions(store, repo)
  const worktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  let localBaseRefDriftWarning: LocalBaseRefDriftWarning | undefined
  args.timing.recordExecutionHost(localWorktreeCreateExecutionHost(gitExecOptions))
  // Resolve ask setup before Git work; checking after add formerly orphaned refused worktrees.
  if ((await getEffectiveHooksAsync(repo))?.scripts.setup) {
    try {
      shouldRunSetupForCreate(repo, resolveRuntimeSetupDecision(request))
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
  // Overlap independent username/base reads to remove one serial Git/config round trip.
  const usernamePromise =
    !request.branchNameOverride && settings.branchPrefix === 'git-username'
      ? resolveLocalGitUsername(repo.path)
      : Promise.resolve('')
  const anchorMemberPlan = resolveProjectPrimaryMembersForWorktree(store, repo, request)
  assertTaskFolderGitMembersShareRootFilesystem(
    anchorMemberPlan,
    () => computeWorkspaceRoot(repo.path, pathSettings),
    gitExecOptions.wslDistro
  )
  const { anchorOverrideBase, anchorDefaultBase } = taskFolderAnchorBases(
    anchorMemberPlan?.anchor,
    request.memberBaseBranches
  )
  const resolvedTrackingBaseProbes = new Map<
    string,
    NonNullable<Awaited<ReturnType<typeof args.resolveRemoteTrackingBase>>>
  >()
  const baseBranchPromise = resolveWorktreeCreateBase({
    requestedBaseBranch: anchorOverrideBase ?? request.baseBranch,
    repoWorktreeBaseRef: anchorDefaultBase ?? repo.worktreeBaseRef,
    resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit(gitExecOptions),
    explicitBaseHint: 'pass an explicit --base-branch',
    isBaseUsable: async (candidate) => {
      const remoteBase = await args.resolveRemoteTrackingBase(
        repo.path,
        candidate,
        worktreeGitOptions
      )
      if (remoteBase) {
        if (await args.hasRemoteTrackingRef(repo.path, remoteBase, worktreeGitOptions)) {
          // Only cache positive tracking hits so transient misses never suppress a refresh.
          resolvedTrackingBaseProbes.set(candidate, remoteBase)
          return true
        }
        return isTrackingCandidateFallbackUsable(
          repo.path,
          candidate,
          remoteBase.ref,
          worktreeGitOptions
        )
      }
      return hasLocalWorktreeBaseRef(repo.path, candidate, worktreeGitOptions)
    },
    onPersistedBaseSelected: async (candidate, defaultBaseRef) => {
      localBaseRefDriftWarning = await getLocalBaseRefDriftWarningForWorktreeCreate(
        repo.path,
        candidate,
        defaultBaseRef,
        worktreeGitOptions
      )
    }
  })
  const [username, baseBranch] = await Promise.all([usernamePromise, baseBranchPromise])
  if (!baseBranch) {
    throw new Error(
      'Could not resolve a default base ref for this repo. Pass an explicit --base-branch and try again.'
    )
  }
  const reusedTrackingBase = resolvedTrackingBaseProbes.get(baseBranch)
  const base = await resolveRuntimeLocalWorktreeCreateBase({
    repoPath: repo.path,
    baseBranch,
    localWorktreeGitOptions: worktreeGitOptions,
    allowLocalBaseFallback: request.allowLocalBaseFallback === true,
    preprobed: reusedTrackingBase ? { remoteTrackingBase: reusedTrackingBase } : undefined,
    resolveRemoteTrackingBase: args.resolveRemoteTrackingBase,
    hasRemoteTrackingRef: args.hasRemoteTrackingRef,
    refreshRemoteTrackingBase: args.refreshRemoteTrackingBase,
    timing: args.timing
  })
  const baseRefRefresh = startRuntimeLocalBaseRefRefresh({
    repoPath: repo.path,
    base,
    allowLocalBaseFallback: request.allowLocalBaseFallback === true,
    localWorktreeGitOptions: worktreeGitOptions,
    hasRemoteTrackingRef: args.hasRemoteTrackingRef,
    refreshRemoteTrackingBase: args.refreshRemoteTrackingBase,
    fetchRemote: args.fetchRemote,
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
  const materializationPlan = resolveProjectPrimaryMembersForWorktree(store, repo, request)
  const multiMemberPlan = materializationPlan?.companions.length ? materializationPlan : null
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
  try {
    const git = await createRuntimeLocalGitWorktree({
      request,
      repo,
      store,
      settings,
      base,
      workspaceRoot: computeWorkspaceRoot(repo.path, pathSettings),
      branchName: candidate.branchName,
      worktreePath: effectiveWorktreePath,
      effectiveSanitizedName: candidate.effectiveSanitizedName,
      checkoutExistingBranch: candidate.checkoutExistingBranch,
      localWorktreeGitOptions: worktreeGitOptions,
      baseRefRefresh,
      rearm: args.rearm,
      timing: args.timing
    })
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
        return args.onWorktreeMetadataPersisted(worktree)
      },
      timing: args.timing
    })
    const staleBaseWarning = [git.staleBaseWarning, materialized.staleBaseWarning]
      .filter(Boolean)
      .join(' ')
    return {
      ...materialized,
      worktreePath: effectiveWorktreePath,
      created: git.created,
      addResult: git.addResult,
      localBaseRefDriftWarning,
      ...(staleBaseWarning ? { staleBaseWarning } : {}),
      ...(base.baseFallback ? { baseFallback: base.baseFallback } : {})
    }
  } finally {
    releaseInFlightHold()
  }
}
