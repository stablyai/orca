import path from 'node:path'
import { worktreeCreateGit } from '../../../git/worktrees/creation/worktree-create-git-executor'
import { localBranchExists } from '../../../git/worktrees/removal/worktree-branch-removal'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  hasGitCompanion,
  resolveProjectPrimaryMembersForWorktree,
  type ProjectMultiMemberWorktreePlan
} from '../task-folder/project-worktree-companion-members'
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
  computeWorkspaceRootAsync,
  getWorktreePathSettings,
  hasRepoWorktreeBasePath
} from '../../../workspaces/paths/worktree-logic'
import { resolveCreateWorkspaceRoot } from '../../../workspaces/creation/create-workspace-root'
import {
  resolveLocalWorktreeCreateBase,
  type RemoteTrackingBaseProbes
} from '../../../workspaces/creation/local-worktree-create-base'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import { canCheckoutExistingLocalBranch } from '../../../workspaces/creation/worktree-create-branch'
import { isRefusedWorktreeAdd } from '../../../workspaces/creation/worktree-create-exact-name'
import { resolveRuntimeLocalWorktreeCreateCandidate } from './runtime-local-worktree-create-candidate'
import {
  createRuntimeLocalGitWorktree,
  startRuntimeLocalBaseRefRefresh
} from './runtime-local-git-worktree-create'
import {
  resolveRuntimeLocalWorktreeCreateBase,
  type RuntimeLocalWorktreeCreateBase
} from './runtime-local-worktree-create-base'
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

function formatLocalBaseWarning(
  base: RuntimeLocalWorktreeCreateBase,
  head: string,
  checkoutExistingBranch: boolean
): string | undefined {
  const drift = base.behindUpstream
  if (checkoutExistingBranch || !drift || drift.oid !== head) {
    return undefined
  }
  const count = (n: number) => `${n} commit${n === 1 ? '' : 's'}`
  const ahead = drift.ahead ? ` and ${count(drift.ahead)} ahead of` : ''
  return `Local base "${base.baseBranch}" was ${count(drift.behind)} behind${ahead} the last fetched "${drift.ref}". To start from the remote branch, fetch first and pass its ref with --base-branch.`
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
  args.timing.recordExecutionHost(localWorktreeCreateExecutionHost(gitExecOptions))
  if (!hasRepoWorktreeBasePath(repo)) {
    // Refuses an unreadable WSL home; one that was read stays cached for the roots below.
    await resolveCreateWorkspaceRoot(repo, pathSettings)
  }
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
  const anchorMemberPlan = resolveProjectPrimaryMembersForWorktree(store, repo, request)
  // Refused before the fetch and any Git work; only multi-member creates resolve the root this early.
  const taskFolderWorkspaceRoot = anchorMemberPlan?.companions.length
    ? await computeWorkspaceRootAsync(repo.path, pathSettings)
    : undefined
  if (taskFolderWorkspaceRoot) {
    assertTaskFolderGitMembersShareRootFilesystem(
      anchorMemberPlan,
      () => taskFolderWorkspaceRoot,
      gitExecOptions.wslDistro
    )
  }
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
  // Only CLI and worker receipts consume this advisory. Desktop creates skip the extra Git work.
  const includeUpstream =
    request.cliProvenance?.kind === 'created-by-cli' || request.warnIfLocalBaseBehind === true
  const base = await resolveRuntimeLocalWorktreeCreateBase({
    repoPath: repo.path,
    baseBranch,
    includeUpstream,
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
    includeUpstream,
    refreshResult,
    allowLocalBaseFallback: request.allowLocalBaseFallback === true,
    localWorktreeGitOptions: worktreeGitOptions,
    hasRemoteTrackingRef: args.hasRemoteTrackingRef,
    refreshRemoteTrackingBase: args.getOrStartRemoteTrackingBaseRefresh,
    fetchMissingBase: args.fetchMissingBase,
    timing: args.timing
  })
  const workspaceRoot =
    taskFolderWorkspaceRoot ?? (await computeWorkspaceRootAsync(repo.path, pathSettings))
  const resolveCandidate = () =>
    args.timing.time('resolve_name', () =>
      resolveRuntimeLocalWorktreeCreateCandidate({
        request,
        repo,
        settings,
        worktreePathSettings: pathSettings,
        workspaceRoot,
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
  const multiMemberPlan = await resolveTaskFolderForCheckout(store, repo, request)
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
      repo,
      store,
      settings,
      base,
      workspaceRoot,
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
    const staleBaseWarning = [
      git.staleBase?.message,
      formatLocalBaseWarning(base, git.created.head, candidate.checkoutExistingBranch),
      materialized.staleBaseWarning
    ]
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
    // Checked after any rollback; a timed-out add skips its rollback and can leave only its branch.
    // A refused add made no checkout, so whatever is at the path belongs to someone else.
    if (
      !registered &&
      request.onUnregisteredCheckoutLeft &&
      (checkoutAdded || !isRefusedWorktreeAdd(error)) &&
      (error instanceof GitCommandTimeoutError ||
        (await runtimePathExists(candidate.worktreePath).catch(() => true)))
    ) {
      request.onUnregisteredCheckoutLeft(composeWorktreeId(repo.id, candidate.worktreePath))
    } else if (
      !registered &&
      request.onUnregisteredBranchLeft &&
      (await createEffectMayRemain({
        repoPath: repo.path,
        worktreePath: candidate.worktreePath,
        branchName: candidate.branchName,
        checkoutExistingBranch: candidate.checkoutExistingBranch,
        gitOptions: worktreeGitOptions,
        companions: checkoutAdded ? multiMemberPlan?.companions : undefined
      }))
    ) {
      request.onUnregisteredBranchLeft()
    }
    throw error
  } finally {
    releaseInFlightHold()
  }
}
