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
  head: string
  base: string
  connectionId?: string | null
  options?: HostedReviewExecutionOptions
}): Promise<{ number: number; url: string } | null> {
  const localGitOptions = getHostedReviewLocalGitOptions(args.options)
  const context = githubRepoContext(args.repoPath, args.connectionId, localGitOptions)
  const { stdout } = await ghExecFileAsync(
    [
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
  const list = JSON.parse(stdout) as {
    number?: number
    url?: string
    isCrossRepository?: boolean
  }[]
  const matches = list.filter((pr) => pr.isCrossRepository === false)
  if (matches.length !== 1 || !matches[0]?.number || !matches[0]?.url) {
    return null
  }
  return { number: matches[0].number, url: matches[0].url }
}
