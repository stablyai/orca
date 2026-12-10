import path from 'node:path'
import { worktreeCreateGit } from '../../../git/worktrees/creation/worktree-create-git-executor'
import { resolveProjectPrimaryMembersForWorktree } from '../task-folder/project-worktree-companion-members'
import { qualifyRefWithRemote } from '../task-folder/task-folder-git'
import { shouldRunSetupForCreate } from '../../../workspace-hooks/effective-hook-config'
import { getEffectiveHooks } from '../../../workspace-hooks/hooks'
import { inheritMainCheckoutTrustForCreatedWorktree } from '../../../agent-launch/trust/worktree-main-checkout-trust'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions,
  getWorktreeMirrorDistro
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
import { hasLocalWorktreeBaseRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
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
  const pathSettings = getWorktreePathSettings(repo, settings, getWorktreeMirrorDistro(store, repo))
  const gitExecOptions = getLocalProjectGitExecOptions(store, repo)
  const worktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  args.timing.recordExecutionHost(localWorktreeCreateExecutionHost(gitExecOptions))
  // Resolve ask setup before Git work; checking after add formerly orphaned refused worktrees.
  if (getEffectiveHooks(repo)?.scripts.setup) {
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
  const anchorMemberPlan = resolveProjectPrimaryMembersForWorktree(args.store, repo)
  const anchorOverrideBase = anchorMemberPlan
    ? qualifyRefWithRemote(
        request.memberBaseBranches?.[anchorMemberPlan.anchor.memberId],
        anchorMemberPlan.anchor.defaultRemote
      )
    : undefined
  const anchorDefaultBase = anchorMemberPlan
    ? qualifyRefWithRemote(
        anchorMemberPlan.anchor.defaultBaseBranch,
        anchorMemberPlan.anchor.defaultRemote
      )
    : undefined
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
      if (
        remoteBase &&
        (await args.hasRemoteTrackingRef(repo.path, remoteBase, worktreeGitOptions))
      ) {
        return true
      }
      return hasLocalWorktreeBaseRef(repo.path, candidate, worktreeGitOptions)
    }
  })
  const [username, baseBranch] = await Promise.all([usernamePromise, baseBranchPromise])
  if (!baseBranch) {
    throw new Error(
      'Could not resolve a default base ref for this repo. Pass an explicit --base-branch and try again.'
    )
  }
  const base = await resolveRuntimeLocalWorktreeCreateBase({
    repoPath: repo.path,
    baseBranch,
    localWorktreeGitOptions: worktreeGitOptions,
    allowLocalBaseFallback: request.allowLocalBaseFallback === true,
    resolveRemoteTrackingBase: args.resolveRemoteTrackingBase,
    hasRemoteTrackingRef: args.hasRemoteTrackingRef,
    refreshRemoteTrackingBase: args.refreshRemoteTrackingBase,
    timing: args.timing
  })
  const baseRefRefresh = startRuntimeLocalBaseRefRefresh({
    repoPath: repo.path,
    base,
    localWorktreeGitOptions: worktreeGitOptions,
    refreshRemoteTrackingBase: args.refreshRemoteTrackingBase,
    fetchRemote: args.fetchRemote,
    timing: args.timing
  })
  const candidate = await args.timing.time('resolve_name', () =>
    resolveRuntimeLocalWorktreeCreateCandidate({
      request,
      repo,
      settings,
      worktreePathSettings: pathSettings,
      workspaceRoot: computeWorkspaceRoot(repo.path, pathSettings),
      username,
      store,
      baseBranch: base.baseBranch,
      remoteTrackingBase: base.remoteTrackingBase,
      localWorktreeGitOptions: worktreeGitOptions,
      hostedReviewExecutionContext: args.hostedReviewExecutionContext,
      pathClaim
    })
  )
  const multiMemberPlan = resolveProjectPrimaryMembersForWorktree(store, repo)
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
    // Ahead of the setup and agent terminals this create goes on to spawn.
    await inheritMainCheckoutTrustForCreatedWorktree({
      enabled: hostSettings.inheritMainCheckoutTrustOnWorktreeCreate === true,
      worktreePath: materialized.worktree.path,
      mainCheckoutPath: repo.path,
      wslDistro: gitExecOptions.wslDistro
    })
    return {
      ...materialized,
      worktreePath: effectiveWorktreePath,
      created: git.created,
      addResult: git.addResult,
      ...(git.staleBaseWarning ? { staleBaseWarning: git.staleBaseWarning } : {}),
      ...(base.baseFallback ? { baseFallback: base.baseFallback } : {})
    }
  } finally {
    releaseInFlightHold()
  }
}
