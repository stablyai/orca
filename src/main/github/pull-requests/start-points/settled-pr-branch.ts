import type { GitPushTarget } from '#shared/worktree/types'

export type StartPointGitExec = (
  args: string[],
  options?: { timeout?: number }
) => Promise<{ stdout: string; stderr: string }>

const BRANCH_CHECK_TIMEOUT_MS = 15_000

/** After a merge or close, the branch name is free for unrelated work. */
export function isSettledPullRequest(state: string | undefined): boolean {
  return state === 'merged' || state === 'closed'
}

/** False when the branch holds other commits or could not be checked. */
export async function isPushTargetFreeForPrHead(
  gitExec: StartPointGitExec,
  { remoteName, remoteUrl, branchName }: GitPushTarget,
  prHeadSha: string,
  deletedIsFree: boolean
): Promise<boolean> {
  const ref = `refs/heads/${branchName}`
  try {
    const { stdout } = await gitExec(
      ['ls-remote', '--end-of-options', remoteUrl ?? remoteName, ref],
      { timeout: BRANCH_CHECK_TIMEOUT_MS }
    )
    const current = stdout
      .split(/\r?\n/)
      .map((line) => line.split('\t'))
      .find(([, name]) => name === ref)
    return current ? current[0] === prHeadSha : deletedIsFree
  } catch {
    return false
  }
}
