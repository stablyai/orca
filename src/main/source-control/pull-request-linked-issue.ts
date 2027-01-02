import type { HostedReviewProvider } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PullRequestLinkedIssue } from '../../shared/source-control/ai/generation/pull-request-generation'
import { githubRepoIdentityKey } from '../../shared/github/repositories/repository-identity-key'
import {
  getGitHubIssueUrlRepository,
  getWorktreeGitHubIssueRepository
} from '../../shared/worktree/github-issue-repository'
import type { GitHubRepositoryIdentity } from '../../shared/github/repositories/repository-identity'
import type { GitLabIssueInfo } from '../../shared/gitlab/gitlab-types'
import type { IssueInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import { getIssue as getGitHubIssue } from '../github/issues/issues'
import { resolveGitHubApiRepositoryCandidates } from '../github/repositories/github-api-repository'
import {
  inferIssueProvider,
  linkedForgeIssueNumber,
  type PullRequestLinkedIssueMeta
} from './linked-issue-provider'

type LocalGitOptions = Pick<GitRuntimeOptions, 'wslDistro' | 'admissionTier'>

function fallbackTitle(
  meta: PullRequestLinkedIssueMeta,
  provider: 'github' | 'gitlab',
  number: number
): string {
  const item = meta.linkedWorkItem
  return item?.provider === provider && item.type === 'issue' && item.number === number
    ? item.title
    : '(title unavailable)'
}

export type LinkedIssueRequest = {
  meta: PullRequestLinkedIssueMeta | null | undefined
  provider?: HostedReviewProvider | null
  repoPath: string
  connectionId?: string | null
  localGitOptions?: LocalGitOptions
}

type LinkedIssueRead = {
  issue: IssueInfo | GitLabIssueInfo | null | undefined
  project?: string
}

/** `undefined` when the linked issue belongs to a repository that is not a remote of this checkout. */
async function readGitHubIssue(
  { meta, repoPath, connectionId, localGitOptions }: LinkedIssueRequest,
  number: number
): Promise<IssueInfo | null | undefined> {
  const linked = getWorktreeGitHubIssueRepository({ ...meta, linkedIssue: number })
  if (!linked) {
    return getGitHubIssue(repoPath, number, connectionId, localGitOptions)
  }
  const read = (repository: GitHubRepositoryIdentity): Promise<IssueInfo | null> =>
    getGitHubIssue(repoPath, number, connectionId, localGitOptions, repository)
  const { candidates: remotes } = await resolveGitHubApiRepositoryCandidates(
    repoPath,
    connectionId,
    localGitOptions
  ).catch(() => ({ candidates: [] }))
  const issue = await read(linked)
  // GitHub answers for a renamed repository with its current name, so the link or a remote may have the old one.
  const names = [linked, getGitHubIssueUrlRepository(issue?.url, number) ?? linked].map(
    githubRepoIdentityKey
  )
  if (remotes.some((remote) => names.includes(githubRepoIdentityKey(remote)))) {
    return issue
  }
  for (const remote of issue ? remotes : []) {
    const current = getGitHubIssueUrlRepository((await read(remote))?.url, number)
    if (current && names.includes(githubRepoIdentityKey(current))) {
      return issue
    }
  }
  return undefined
}

/** The number {linkedIssue} expands to; null for a GitLab issue of another project, where `Fixes #N` closes the wrong one. */
export async function linkedIssueNumberForTemplate(
  template: string | undefined,
  { meta, provider, repoPath, connectionId, localGitOptions }: LinkedIssueRequest
): Promise<number | null> {
  // The GitLab check can be slow, so a template without the number must not wait for it.
  if (!template?.includes('linkedIssue')) {
    return null
  }
  const number = linkedForgeIssueNumber(meta, provider)
  if (!meta || number === null || inferIssueProvider(meta, provider) !== 'gitlab') {
    return number
  }
  const { isLinkedGitLabIssueInOriginProject } =
    await import('../gitlab/issues/linked-gitlab-issue')
  const isBareNumberSafe = await isLinkedGitLabIssueInOriginProject(
    repoPath,
    number,
    [meta.linkedWorkItem, ...(meta.linkedItems ?? [])],
    connectionId,
    localGitOptions
    // A lookup that timed out in the queue must not stop the message from being generated.
  ).catch(() => false)
  return isBareNumberSafe ? number : null
}

export async function loadPullRequestLinkedIssue(
  args: LinkedIssueRequest
): Promise<PullRequestLinkedIssue | null> {
  if (!args.meta) {
    return null
  }
  const provider = inferIssueProvider(args.meta, args.provider)
  const number = linkedForgeIssueNumber(args.meta, args.provider)
  if (!provider || number === null) {
    return null
  }

  const read: LinkedIssueRead | undefined =
    provider === 'github'
      ? { issue: await readGitHubIssue(args, number) }
      : await (
          await import('../gitlab/issues/linked-gitlab-issue')
        ).getLinkedGitLabIssue(
          args.repoPath,
          number,
          [args.meta.linkedWorkItem, ...(args.meta.linkedItems ?? [])],
          args.connectionId,
          args.localGitOptions
        )

  // Others can read the PR, so text of an outside issue, which may be private, stays out of the prompt.
  if (read?.issue === undefined) {
    return null
  }
  const { issue, project } = read
  return {
    provider,
    number,
    ...(project ? { project } : {}),
    title: issue?.title || fallbackTitle(args.meta, provider, number),
    description: issue?.description ?? ''
  }
}
