import {
  resolveGitHubTargetRemoteUrls,
  resolveSameRepoGitHubLinkedIssueNumber
} from '#shared/github/repositories/github-linked-issue-repo-match'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewProvider } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PullRequestLinkedIssue } from '../../shared/source-control/ai/generation/pull-request-generation'
import {
  commandInputTemplateReferencesLinkedIssue,
  isLinkedIssueNumber
} from '../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import { githubRepoIdentityKey } from '../../shared/github/repositories/repository-identity-key'
import {
  getGitHubIssueUrlRepository,
  getWorktreeGitHubIssueRepository,
  getWorktreeGitHubIssueUrl
} from '../../shared/worktree/github-issue-repository'
import type { GitHubRepositoryIdentity } from '../../shared/github/repositories/repository-identity'
import type { WorkspaceAttachment, WorkspaceLinkedItem } from '../../shared/worktree/types'
import type { GitLabIssueInfo } from '../../shared/gitlab/gitlab-types'
import type { IssueInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import { getIssue as getGitHubIssue } from '../github/issues/issues'
import { readCachedRemoteVerbose } from '../git/remotes/remote-verbose-cache'
import { resolveGitHubApiRepositoryCandidates } from '../github/repositories/github-api-repository'
import {
  expandSshAliasInRemoteUrl,
  matchesRenamedGitHubTargetRepository
} from './github-linked-issue-rename-match'

export type PullRequestLinkedIssueMeta = {
  linkedIssue?: number | null
  linkedGitLabIssue?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
}

type LocalGitOptions = Pick<GitRuntimeOptions, 'wslDistro' | 'admissionTier'>

function inferIssueProvider(
  meta: PullRequestLinkedIssueMeta,
  provider?: HostedReviewProvider | null
): 'github' | 'gitlab' | null {
  if (provider === 'github' || provider === 'gitlab') {
    return provider
  }
  if (provider) {
    return null
  }
  if (
    meta.linkedWorkItem?.type === 'issue' &&
    (meta.linkedWorkItem.provider === 'github' || meta.linkedWorkItem.provider === 'gitlab')
  ) {
    return meta.linkedWorkItem.provider
  }
  const hasGitHub = isLinkedIssueNumber(meta.linkedIssue)
  const hasGitLab = isLinkedIssueNumber(meta.linkedGitLabIssue)
  return hasGitHub === hasGitLab ? null : hasGitHub ? 'github' : 'gitlab'
}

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

type LinkedIssueRequest = {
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

export async function loadPullRequestLinkedIssue(
  args: LinkedIssueRequest
): Promise<PullRequestLinkedIssue | null> {
  if (!args.meta) {
    return null
  }
  const provider = inferIssueProvider(args.meta, args.provider)
  const number =
    provider === 'github'
      ? args.meta.linkedIssue
      : provider === 'gitlab'
        ? args.meta.linkedGitLabIssue
        : null
  if (!provider || !isLinkedIssueNumber(number)) {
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

/** Resolve `{linkedIssue}` only when the linked GitHub issue belongs to this checkout's repository. */
export async function resolveSourceControlAiSameRepoLinkedIssue(args: {
  meta: PullRequestLinkedIssueMeta | null | undefined
  repoPath: string
  repoId?: string | null
  repo?: Pick<Repo, 'id' | 'gitRemoteIdentity' | 'upstream'> | null
  localGitOptions?: LocalGitOptions
  commandInputTemplate?: string
  allowRemoteRenameLookup?: boolean
}): Promise<number | null> {
  const { meta, repoPath, repoId, repo, localGitOptions, commandInputTemplate } = args
  if (
    commandInputTemplate !== undefined &&
    !commandInputTemplateReferencesLinkedIssue(commandInputTemplate)
  ) {
    return null
  }
  if (!meta || !isLinkedIssueNumber(meta.linkedIssue)) {
    return null
  }
  const issueNumber = meta.linkedIssue
  const issueUrl = getWorktreeGitHubIssueUrl({
    linkedIssue: issueNumber,
    linkedWorkItem: meta.linkedWorkItem,
    linkedItems: meta.linkedItems
  })
  const linkedRepo = getWorktreeGitHubIssueRepository({
    linkedIssue: issueNumber,
    linkedWorkItem: meta.linkedWorkItem,
    linkedItems: meta.linkedItems
  })
  if (!linkedRepo) {
    return resolveSameRepoGitHubLinkedIssueNumber({ meta, repoId, repo })
  }
  const rawTargetRemotes = await readCachedRemoteVerbose(repoPath, localGitOptions)
    .then((stdout) => resolveGitHubTargetRemoteUrls(stdout))
    .catch(() => undefined)
  const targetRemotes = rawTargetRemotes
    ? {
        originUrl: await expandSshAliasInRemoteUrl(
          rawTargetRemotes.originUrl,
          repoPath,
          localGitOptions
        ),
        upstreamUrl: await expandSshAliasInRemoteUrl(
          rawTargetRemotes.upstreamUrl,
          repoPath,
          localGitOptions
        )
      }
    : undefined
  const localMatch = resolveSameRepoGitHubLinkedIssueNumber({
    meta,
    repoId,
    repo,
    targetRemotes
  })
  if (localMatch !== null || args.allowRemoteRenameLookup === false) {
    return localMatch
  }
  const renamedMatch = await matchesRenamedGitHubTargetRepository({
    repoPath,
    issueNumber,
    linkedRepo,
    issueUrl,
    targetRemotes,
    repo,
    localGitOptions
  })
  return renamedMatch ? issueNumber : null
}

/** Reuse the PR issue loader's GitHub verdict for `{linkedIssue}` instead of repeating GitHub reads. */
export async function resolvePullRequestTemplateLinkedIssue(args: {
  meta: PullRequestLinkedIssueMeta | null | undefined
  provider?: HostedReviewProvider | null
  linkedIssueDetails: PullRequestLinkedIssue | null
  commandInputTemplate?: string
  repoPath: string
  repoId?: string | null
  repo?: Pick<Repo, 'id' | 'gitRemoteIdentity' | 'upstream'> | null
  localGitOptions?: LocalGitOptions
}): Promise<number | null> {
  if (!commandInputTemplateReferencesLinkedIssue(args.commandInputTemplate)) {
    return null
  }
  if (args.linkedIssueDetails?.provider === 'github') {
    return args.linkedIssueDetails.number
  }
  const githubAlreadyChecked =
    args.meta !== null &&
    args.meta !== undefined &&
    inferIssueProvider(args.meta, args.provider) === 'github'
  return resolveSourceControlAiSameRepoLinkedIssue({
    meta: args.meta,
    repoPath: args.repoPath,
    repoId: args.repoId,
    repo: args.repo,
    localGitOptions: args.localGitOptions,
    commandInputTemplate: args.commandInputTemplate,
    allowRemoteRenameLookup: !githubAlreadyChecked
  })
}
