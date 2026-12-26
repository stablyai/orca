import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import {
  hasLocalWorktreeBaseRef,
  isTrackingCandidateFallbackUsable
} from '../../git/worktrees/creation/worktree-base-ref-probe'
import { findFetchedRemoteBase } from '../../runtime/repositories/remote-tracking-base-resolution'
import type { RemoteTrackingBase } from '../../runtime/repositories/runtime-remote-fetch-controller'
import { resolveWorktreeCreateBase } from './worktree-create-base'

export type RemoteTrackingBaseProbes = {
  resolveRemoteTrackingBase: (
    repoPath: string,
    baseBranch: string,
    options?: LocalGitExecOptions
  ) => Promise<RemoteTrackingBase | null>
  hasRemoteTrackingRef: (
    repoPath: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<boolean>
}

/** Pick a create's base; `trackingBase` is set only when choosing it proved that tracking ref present. */
export async function resolveLocalWorktreeCreateBase(
  args: Omit<Parameters<typeof resolveWorktreeCreateBase>[0], 'isBaseUsable'> & {
    repoPath: string
    gitOptions: LocalGitExecOptions
    probes: RemoteTrackingBaseProbes
  }
): Promise<{ baseBranch: string; trackingBase?: RemoteTrackingBase } | null> {
  const { repoPath, gitOptions, probes, ...baseArgs } = args
  let trackingBase: RemoteTrackingBase | undefined
  let remoteOnlyName: string | undefined
  const baseBranch = await resolveWorktreeCreateBase({
    ...baseArgs,
    isBaseUsable: async (candidate) => {
      const remoteBase = await probes.resolveRemoteTrackingBase(repoPath, candidate, gitOptions)
      if (!remoteBase) {
        if (await hasLocalWorktreeBaseRef(repoPath, candidate, gitOptions)) {
          return true
        }
        const remoteOnlyBase = await findFetchedRemoteBase(repoPath, candidate, gitOptions)
        if (!remoteOnlyBase) {
          return false
        }
        trackingBase = remoteOnlyBase
        remoteOnlyName = remoteOnlyBase.base
        return true
      }
      if (await probes.hasRemoteTrackingRef(repoPath, remoteBase, gitOptions)) {
        // Only report positive tracking hits so transient misses never suppress a refresh.
        trackingBase = remoteBase
        return true
      }
      return isTrackingCandidateFallbackUsable(repoPath, candidate, remoteBase.ref, gitOptions)
    }
  })
  return baseBranch ? { baseBranch: remoteOnlyName ?? baseBranch, trackingBase } : null
}
