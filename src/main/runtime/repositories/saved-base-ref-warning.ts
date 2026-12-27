import { readDefaultBaseRefWithLocalGit } from '../../git/refs/resolution/repo-default-base-ref'
import { probeLocalExactCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveLocalWorktreeCreateBase } from '../../workspaces/creation/local-worktree-create-base'
import { resolveRemoteTrackingBase } from './remote-tracking-base-resolution'

/** Says where new workspaces really start when a create can't use the saved base ref; undefined when it can. */
export async function savedBaseRefWarning(
  repoPath: string,
  baseRef: string
): Promise<string | undefined> {
  // The rule a create uses, without its fetch.
  const chosen = await resolveLocalWorktreeCreateBase({
    repoPath,
    repoWorktreeBaseRef: baseRef,
    resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit({ cwd: repoPath }),
    gitOptions: {},
    probes: {
      resolveRemoteTrackingBase,
      hasRemoteTrackingRef: async (path, base) =>
        (await probeLocalExactCommitRef(path, base.ref)).status !== 'absent',
      getOrStartRemoteTrackingBaseRefresh: async () => ({ ok: true })
    }
  })
  if (chosen && (chosen.trackingBase || chosen.baseBranch === baseRef)) {
    return undefined
  }
  const reason = `Base ref "${baseRef}" was saved, but it is not a branch, full ref or full commit ID in this repository`
  return chosen
    ? `${reason}, so new workspaces start from ${chosen.baseBranch} instead.`
    : `${reason}, so new workspaces need an explicit base branch.`
}
