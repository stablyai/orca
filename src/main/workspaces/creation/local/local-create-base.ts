import type { WorktreeCreateBaseFallback } from '#shared/worktree/create-types'
import type { LocalBaseRefDriftWarning } from '#shared/worktree/base-refs/base-ref-drift-types'
import { getLocalBaseRefDriftWarningForWorktreeCreate } from '../../../git/worktrees/creation/worktree-base-drift-warning'
import { resolveLocalGitUsername } from '../../../git/repositories/git-username'
import { readDefaultBaseRefWithLocalGit } from '../../../git/refs/resolution/repo-default-base-ref'
import {
  probeLocalExactCommitRef,
  probeLocalWorktreeBaseRef,
  resolveExactLocalBranchRef
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import type { VerifiedWorktreeBase } from '../../../git/worktrees/worktree-operation-options'
import { resolveRemoteOnlyBase } from '../../../runtime/repositories/remote-tracking-base-resolution'
import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../../../runtime/repositories/runtime-remote-fetch-controller'
import {
  hasGitCompanion,
  resolveProjectPrimaryMembersForWorktree
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-members'
import { taskFolderAnchorBases } from '../../../runtime/workspaces/task-folder/task-folder-remote-base'
import { assertTaskFolderGitMembersShareRootFilesystem } from '../../../runtime/workspaces/task-folder/task-folder-wsl-member-placement'
import {
  resolveLocalWorktreeCreateBase,
  type LocalWorktreeCreateBase
} from '../local-worktree-create-base'
import { fetchMissingCreateBase } from '../missing-create-base-fetch'
import { withStoredBranchPrefixCase } from '../stored-branch-prefix'
import { computeWorkspaceRootAsync } from '../../paths/worktree-logic'
import { emitLocalCreateProgress, type LocalWorktreeCreate } from './local-create-context'

/** The commit-ish a create starts from, and how it was reached. */
export type LocalCreateBase = {
  baseBranch: string
  remoteTrackingBase: RemoteTrackingBase | null
  verifiedBase?: VerifiedWorktreeBase
  baseFallback?: WorktreeCreateBaseFallback
}

export type LocalBaseRefresh = {
  base: RemoteTrackingBase
  hadLocalBaseRef: boolean
  promise: Promise<RemoteFetchResult>
}

export type StartedLocalCreateBase = {
  base: LocalCreateBase
  /** Left running so naming overlaps it; settling awaits it. */
  refresh: LocalBaseRefresh | null
  legacyFetch: Promise<void> | null
}

/** Picks the base while the branch prefix resolves beside it. */
export async function chooseLocalCreateBase(create: LocalWorktreeCreate): Promise<{
  username: string
  /** The create's settings, with the branch prefix spelled as the repo stores it. */
  branchSettings: LocalWorktreeCreate['settings']
  chosenBase: LocalWorktreeCreateBase
  localBaseRefDriftWarning: LocalBaseRefDriftWarning | undefined
  taskFolderWorkspaceRoot: string | undefined
}> {
  const { args, repo, store, settings, gitExecOptions } = create
  // Resolve username only for generated username-prefixed branches; overlap its independent probe with base resolution.
  const usernamePromise =
    !args.branchNameOverride && settings.branchPrefix === 'git-username'
      ? resolveLocalGitUsername(repo, store)
      : Promise.resolve('')
  const anchorMemberPlan = resolveProjectPrimaryMembersForWorktree(store, repo, args)
  const branchSettingsPromise =
    args.branchNameOverride || hasGitCompanion(anchorMemberPlan)
      ? Promise.resolve(settings)
      : usernamePromise.then((username) =>
          withStoredBranchPrefixCase(repo.path, create.gitOptions, settings, username)
        )
  // Refused before the fetch and any Git work; only multi-member creates resolve the root this early.
  const taskFolderWorkspaceRoot = anchorMemberPlan?.companions.length
    ? await computeWorkspaceRootAsync(repo.path, create.pathSettings)
    : undefined
  if (anchorMemberPlan && taskFolderWorkspaceRoot) {
    assertTaskFolderGitMembersShareRootFilesystem(
      anchorMemberPlan,
      () => taskFolderWorkspaceRoot,
      gitExecOptions.wslDistro
    )
  }
  let localBaseRefDriftWarning: LocalBaseRefDriftWarning | undefined
  const chosenBasePromise = taskFolderAnchorBases(
    repo.path,
    anchorMemberPlan?.anchor,
    args,
    create.gitOptions
  ).then(({ anchorOverrideBase, anchorDefaultBase }) =>
    resolveLocalWorktreeCreateBase({
      repoPath: repo.path,
      requestedBaseBranch: anchorOverrideBase ?? args.baseBranch,
      repoWorktreeBaseRef: anchorDefaultBase ?? repo.worktreeBaseRef,
      resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit(gitExecOptions),
      gitOptions: create.gitOptions,
      probes: create.runtime.parts.workspaces.remoteFetches,
      onPersistedBaseSelected: async (baseRef, defaultBaseRef) => {
        localBaseRefDriftWarning = await getLocalBaseRefDriftWarningForWorktreeCreate(
          repo.path,
          baseRef,
          defaultBaseRef,
          create.gitOptions
        )
      }
    })
  )
  const [username, branchSettings, chosenBase] = await Promise.all([
    usernamePromise,
    branchSettingsPromise,
    chosenBasePromise
  ])
  if (!chosenBase) {
    throw new Error(
      'Could not resolve a default base ref for this repo. Pick a base branch explicitly and try again.'
    )
  }
  return {
    username,
    branchSettings,
    chosenBase,
    localBaseRefDriftWarning,
    taskFolderWorkspaceRoot
  }
}

/** Starts the base's fetch, or falls back to a local branch when its tracking ref is missing. */
export async function startLocalCreateBase(
  create: LocalWorktreeCreate,
  { baseBranch, trackingBase, refreshResult }: LocalWorktreeCreateBase
): Promise<StartedLocalCreateBase> {
  const { repo, runtime, gitOptionArgs } = create
  const remoteTrackingBase =
    trackingBase ??
    (await runtime.parts.workspaces.remoteFetches.resolveRemoteTrackingBase(
      repo.path,
      baseBranch,
      ...gitOptionArgs
    ))
  if (!remoteTrackingBase) {
    return startUntrackedBase(create, baseBranch)
  }
  const hadLocalBaseRef =
    trackingBase !== undefined || (await hasTrackingRef(create, baseBranch, remoteTrackingBase))
  // Offline creation can still use an exact local branch when tracking ref is missing.
  const localBase = hadLocalBaseRef
    ? null
    : await findLocalFallbackBase(create, baseBranch, remoteTrackingBase)
  if (localBase) {
    return { base: localBase, refresh: null, legacyFetch: null }
  }
  emitLocalCreateProgress(create, 'fetching')
  return {
    base: { baseBranch, remoteTrackingBase },
    refresh: {
      base: remoteTrackingBase,
      hadLocalBaseRef,
      promise: refreshResult
        ? Promise.resolve(refreshResult)
        : refreshTrackingBase(create, remoteTrackingBase)
    },
    legacyFetch: null
  }
}

/** Without a tracking ref: a usable local ref, or a branch only the remote has. */
async function startUntrackedBase(
  create: LocalWorktreeCreate,
  baseBranch: string
): Promise<StartedLocalCreateBase> {
  const { repo, runtime, gitExecOptions, gitOptionArgs } = create
  const localBase = await probeLocalWorktreeBaseRef(repo.path, baseBranch, gitExecOptions)
  const base = { baseBranch, remoteTrackingBase: null, verifiedBase: localBase.verified }
  if (localBase.usable) {
    return { base, refresh: null, legacyFetch: null }
  }
  emitLocalCreateProgress(create, 'fetching')
  const legacyFetch = fetchMissingCreateBase(
    repo,
    baseBranch,
    runtime.parts.workspaces.remoteFetches,
    ...gitOptionArgs
  ).catch(() => undefined)
  const remoteTrackingBase = await resolveRemoteOnlyBase(
    repo.path,
    baseBranch,
    gitExecOptions,
    (candidate) => refreshTrackingBase(create, candidate),
    () => legacyFetch
  )
  if (!remoteTrackingBase) {
    return { base, refresh: null, legacyFetch }
  }
  return {
    base: { ...base, baseBranch: remoteTrackingBase.base, remoteTrackingBase },
    refresh: {
      base: remoteTrackingBase,
      hadLocalBaseRef: true,
      promise: refreshTrackingBase(create, remoteTrackingBase)
    },
    legacyFetch
  }
}

function refreshTrackingBase(
  { repo, runtime, gitOptionArgs }: LocalWorktreeCreate,
  base: RemoteTrackingBase
): Promise<RemoteFetchResult> {
  return runtime.parts.workspaces.remoteFetches.getOrStartRemoteTrackingBaseRefresh(
    repo.path,
    base,
    ...gitOptionArgs
  )
}

async function hasTrackingRef(
  { repo, runtime, gitExecOptions, gitOptionArgs }: LocalWorktreeCreate,
  baseBranch: string,
  base: RemoteTrackingBase
): Promise<boolean> {
  if (
    await runtime.parts.workspaces.remoteFetches.hasRemoteTrackingRef(
      repo.path,
      base,
      ...gitOptionArgs
    )
  ) {
    return true
  }
  // Confirm true absence before switching to a local fallback so a transient object read error never picks a different branch.
  const { status } = await probeLocalExactCommitRef(repo.path, base.ref, gitExecOptions)
  if (status === 'unknown') {
    throw new Error(
      `Could not verify base ref "${baseBranch}". Check your repository and try again.`
    )
  }
  return status === 'present'
}

/** The local branch named exactly like the base, else like its remote branch. */
export async function findLocalFallbackBase(
  { repo, gitExecOptions }: LocalWorktreeCreate,
  baseBranch: string,
  trackingBase: RemoteTrackingBase
): Promise<LocalCreateBase | null> {
  for (const localRef of [baseBranch, trackingBase.branch]) {
    const branchRef = await resolveExactLocalBranchRef(repo.path, localRef, gitExecOptions)
    if (branchRef) {
      return {
        baseBranch: branchRef,
        remoteTrackingBase: null,
        baseFallback: { requestedRef: trackingBase.base, localRef }
      }
    }
  }
  return null
}
