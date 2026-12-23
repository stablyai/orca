import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { withRepositoryGitCause } from '../repository-git-cause'
import { reviewHeadRemoteRefComponent } from '../../../shared/worktree/hosted-review/review-head-tracking-ref'

type LocalGitExecOptions = {
  cwd: string
  wslDistro?: string
}

// Resolve remote identity fresh before constructing its durable review ref (global URL rewrites can change it),
// with actionable errors for missing remotes.
export async function getReviewHeadRemoteComponent(
  remote: string,
  localGitExecOptions: LocalGitExecOptions
): Promise<string> {
  let remoteUrl: string
  try {
    const { stdout } = await withRepositoryGitCause(
      localGitExecOptions.cwd,
      localGitExecOptions,
      { family: 'refs', reason: 'remote-probe', cache: 'uncached' },
      () => gitExecFileAsync(['remote', 'get-url', remote], localGitExecOptions)
    )
    remoteUrl = stdout.trim()
  } catch {
    remoteUrl = ''
  }
  if (!remoteUrl) {
    throw new Error(`Remote "${remote}" is not configured.`)
  }
  return reviewHeadRemoteRefComponent(remote, remoteUrl)
}
