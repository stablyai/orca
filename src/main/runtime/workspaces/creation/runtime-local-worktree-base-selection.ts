import { getLocalBaseRefDriftWarningForWorktreeCreate } from '../../../git/worktrees/creation/worktree-base-drift-warning'
import {
  hasLocalWorktreeBaseRef,
  isTrackingCandidateFallbackUsable
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import {
  readDefaultBaseRefWithLocalGit,
  type LocalGitExecOptions
} from '../../../git/refs/resolution/repo-default-base-ref'
import { resolveWorktreeCreateBase } from '../../../workspaces/creation/worktree-create-base'
import type { LocalBaseRefDriftWarning } from '../../../../shared/worktree/base-refs/base-ref-drift-types'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'

type RuntimeLocalWorktreeBaseSelectionArgs = {
  repoPath: string
  requestedBaseBranch?: string
  persistedBaseRef?: string | null
  gitExecOptions: Parameters<typeof readDefaultBaseRefWithLocalGit>[0]
  worktreeGitOptions: LocalGitExecOptions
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
}

/** Selects the create base, with the tracking base it already probed and any stale-base advisory. */
export async function selectRuntimeLocalWorktreeBase(
  args: RuntimeLocalWorktreeBaseSelectionArgs
): Promise<{
  baseBranch: string | null
  probedTrackingBase?: RemoteTrackingBase
  localBaseRefDriftWarning?: LocalBaseRefDriftWarning
}> {
  const { repoPath, worktreeGitOptions } = args
  const resolvedTrackingBaseProbes = new Map<string, RemoteTrackingBase>()
  let localBaseRefDriftWarning: LocalBaseRefDriftWarning | undefined
  const baseBranch = await resolveWorktreeCreateBase({
    requestedBaseBranch: args.requestedBaseBranch,
    repoWorktreeBaseRef: args.persistedBaseRef,
    resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit(args.gitExecOptions),
    explicitBaseHint: 'pass an explicit --base-branch',
    isBaseUsable: async (candidate) => {
      const remoteBase = await args.resolveRemoteTrackingBase(
        repoPath,
        candidate,
        worktreeGitOptions
      )
      if (remoteBase) {
        if (await args.hasRemoteTrackingRef(repoPath, remoteBase, worktreeGitOptions)) {
          // Only cache positive tracking hits so transient misses never suppress a refresh.
          resolvedTrackingBaseProbes.set(candidate, remoteBase)
          return true
        }
        return isTrackingCandidateFallbackUsable(
          repoPath,
          candidate,
          remoteBase.ref,
          worktreeGitOptions
        )
      }
      return hasLocalWorktreeBaseRef(repoPath, candidate, worktreeGitOptions)
    },
    onPersistedBaseSelected: async (candidate, defaultBaseRef) => {
      localBaseRefDriftWarning = await getLocalBaseRefDriftWarningForWorktreeCreate(
        repoPath,
        candidate,
        defaultBaseRef,
        worktreeGitOptions
      )
    }
  })
  return {
    baseBranch,
    probedTrackingBase: baseBranch ? resolvedTrackingBaseProbes.get(baseBranch) : undefined,
    localBaseRefDriftWarning
  }
}
