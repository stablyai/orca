import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { ghRepoExecOptions, githubRepoContext } from '../../repositories/github-repository-identity'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../../source-control/hosted-review-git-options'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'

export async function findOpenPRByHeadBase(args: {
  repoPath: string
  repo: GitHubApiRepository
  /** `owner:branch` for a fork, which `gh pr list --head` cannot filter by. */
  head: string
  base: string
  connectionId?: string | null
  options?: HostedReviewExecutionOptions
}): Promise<{ number: number; url: string } | null> {
  const localGitOptions = getHostedReviewLocalGitOptions(args.options)
  const context = githubRepoContext(args.repoPath, args.connectionId, localGitOptions)
  const fromFork = args.head.includes(':')
  const { stdout } = await ghExecFileAsync(
    fromFork
      ? [
          'api',
          `repos/${args.repo.owner}/${args.repo.repo}/pulls?state=open&per_page=2&${new URLSearchParams({ head: args.head, base: args.base })}`
        ]
      : [
          'pr',
          'list',
          '--repo',
          `${args.repo.owner}/${args.repo.repo}`,
          '--head',
          args.head,
          '--base',
          args.base,
          '--state',
          'open',
          '--limit',
          '2',
          '--json',
          'number,url,isCrossRepository'
        ],
    {
      ...ghRepoExecOptions(context),
      ...githubHostExecOptions(args.repo)
    }
  )
  const list: { number?: number; url?: string; html_url?: string; isCrossRepository?: boolean }[] =
    JSON.parse(stdout)
  const matches = fromFork ? list : list.filter((pr) => pr.isCrossRepository === false)
  const url = fromFork ? matches[0]?.html_url : matches[0]?.url
  if (matches.length !== 1 || !matches[0]?.number || !url) {
    return null
  }
  return { number: matches[0].number, url }
}
