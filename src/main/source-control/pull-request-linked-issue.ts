import type { HostedReviewProvider } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PullRequestLinkedIssue } from '../../shared/source-control/ai/generation/pull-request-generation'
import { isLinkedIssueNumber } from '../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import { githubRepoIdentityKey } from '../../shared/github/repositories/repository-identity-key'
import {
  getGitHubIssueUrlRepository,
  getWorktreeGitHubIssueRepository
} from '../../shared/worktree/github-issue-repository'
import type { GitHubRepositoryIdentity } from '../../shared/github/repositories/repository-identity'
import type { WorkspaceAttachment, WorkspaceLinkedItem } from '../../shared/worktree/types'
import type { GitLabIssueInfo } from '../../shared/gitlab/gitlab-types'
import type { IssueInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import { getIssue as getGitHubIssue } from '../github/issues/issues'
import { resolveGitHubApiRepositoryCandidates } from '../github/repositories/github-api-repository'

export type PullRequestLinkedIssueMeta = {
  linkedIssue?: number | null
  linkedGitLabIssue?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
}

type LocalGitOptions = Pick<GitRuntimeOptions, 'wslDistro' | 'admissionTier'>
type LinkedIssueProvider = 'github' | 'gitlab' | 'gitea'

function inferIssueProvider(
  meta: PullRequestLinkedIssueMeta,
  provider?: HostedReviewProvider | null
): LinkedIssueProvider | null {
  if (provider === 'github' || provider === 'gitlab' || provider === 'gitea') {
    return provider
  }
  if (provider) {
    return null
  }
  if (
    meta.linkedWorkItem?.type === 'issue' &&
    (meta.linkedWorkItem.provider === 'github' ||
      meta.linkedWorkItem.provider === 'gitlab' ||
      meta.linkedWorkItem.provider === 'gitea')
  ) {
    return meta.linkedWorkItem.provider
  }
  const hasGitHub = isLinkedIssueNumber(meta.linkedIssue)
  const hasGitLab = isLinkedIssueNumber(meta.linkedGitLabIssue)
  return hasGitHub === hasGitLab ? null : hasGitHub ? 'github' : 'gitlab'
}

function fallbackTitle(
  meta: PullRequestLinkedIssueMeta,
  provider: LinkedIssueProvider,
  number: number
): string {
  const item = meta.linkedWorkItem
  return item?.provider === provider && item.type === 'issue' && item.number === number
    ? item.title
    : '(title unavailable)'
}

type LinkedIssueRequest = {
  meta: PullRequestLinkedIssueMeta | null | undefined
  provider?: HostedReviewProvider | null
  repoPath: string
  connectionId?: string | null
  localGitOptions?: LocalGitOptions
}

type LinkedIssueRead = {
  issue: Pick<IssueInfo | GitLabIssueInfo, 'title' | 'description'> | null | undefined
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

async function readGiteaIssue(
  { repoPath, connectionId, localGitOptions }: LinkedIssueRequest,
  linked: WorkspaceLinkedItem
): Promise<LinkedIssueRead['issue']> {
  const { getLinkedGiteaIssue } = await import('../gitea/issues/linked-gitea-issue')
  const wslDistro = localGitOptions?.wslDistro
  const issue = await getLinkedGiteaIssue(
    { repoPath, connectionId, localGitOptions: wslDistro ? { wslDistro } : undefined },
    linked
  )
  return issue && { title: issue.title, description: issue.body ?? '' }
}

export async function loadPullRequestLinkedIssue(
  args: LinkedIssueRequest
): Promise<PullRequestLinkedIssue | null> {
  if (!args.meta) {
    return null
  }
  const provider = inferIssueProvider(args.meta, args.provider)
  // Gitea issues are linked only through the workspace's linked work item.
  const linkedItem = provider === 'gitea' ? args.meta.linkedWorkItem : null
  const giteaIssue =
    linkedItem?.provider === 'gitea' && linkedItem.type === 'issue' ? linkedItem : null
  const number =
    provider === 'github'
      ? args.meta.linkedIssue
      : provider === 'gitlab'
        ? args.meta.linkedGitLabIssue
        : giteaIssue?.number
  if (!provider || !isLinkedIssueNumber(number)) {
    return null
  }

  const read: LinkedIssueRead | undefined =
    provider === 'github'
      ? { issue: await readGitHubIssue(args, number) }
      : giteaIssue
        ? { issue: await readGiteaIssue(args, giteaIssue) }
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
