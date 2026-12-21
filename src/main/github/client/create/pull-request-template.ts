import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { ghRepoExecOptions, githubRepoContext } from '../../repositories/github-repository-identity'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../../source-control/hosted-review-git-options'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
export async function findOpenPRByHeadBase(args: {
  repoPath: string
  repo: GitHubApiRepository
  /** `owner:branch`, which `gh pr list --head` cannot filter by. */
  head: string
  base: string
  connectionId?: string | null
  options?: HostedReviewExecutionOptions
}): Promise<{ number: number; url: string } | null> {
  const localGitOptions = getHostedReviewLocalGitOptions(args.options)
  const context = githubRepoContext(args.repoPath, args.connectionId, localGitOptions)
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      `repos/${args.repo.owner}/${args.repo.repo}/pulls?state=open&per_page=2&${new URLSearchParams({ head: args.head, base: args.base })}`
    ],
    {
      ...ghRepoExecOptions(context),
      ...githubHostExecOptions(args.repo)
    }
  )
  const list: { number?: number; html_url?: string }[] = JSON.parse(stdout)
  if (list.length !== 1 || !list[0]?.number || !list[0]?.html_url) {
    return null
  }
  return { number: list[0].number, url: list[0].html_url }
}
