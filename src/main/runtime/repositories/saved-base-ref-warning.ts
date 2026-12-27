import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { isSafeGitRefName } from '#shared/git/status/git-status-upstream-ref'
import { readDefaultBaseRefWithLocalGit } from '../../git/refs/resolution/repo-default-base-ref'
import { probeLocalExactCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveLocalWorktreeCreateBase } from '../../workspaces/creation/local-worktree-create-base'
import { resolveRemoteTrackingBase } from './remote-tracking-base-resolution'

/** Throws when Git couldn't answer, which the create's own check reads as missing. */
async function isMissingCommit(repoPath: string, revision: string): Promise<boolean> {
  try {
    await gitExecFileAsync(['rev-parse', '--verify', '--quiet', `${revision}^{commit}`], {
      cwd: repoPath
    })
    return false
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) {
      return true
    }
    throw error
  }
}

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
  const isRevision = isFullGitObjectId(baseRef) || !isSafeGitRefName(`refs/heads/${baseRef}`)
  if (isRevision && !(await isMissingCommit(repoPath, baseRef))) {
    return undefined
  }
  const reason = `Base ref "${baseRef}" was saved, but it is not a branch, full ref or full commit ID in this repository`
  return chosen
    ? `${reason}, so new workspaces start from ${chosen.baseBranch} instead.`
    : `${reason}, so new workspaces need an explicit base branch.`
}
