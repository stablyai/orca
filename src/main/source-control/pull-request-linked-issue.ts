import {
  resolveGitHubTargetRemoteUrls,
  resolveSameRepoGitHubLinkedIssueNumber,
  type GitHubTargetRemoteUrls
} from '#shared/github/repositories/github-linked-issue-repo-match'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewProvider } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PullRequestLinkedIssue } from '../../shared/source-control/ai/generation/pull-request-generation'
import { isLinkedIssueNumber } from '../../shared/source-control/ai/recipes/source-control-ai-action-variables'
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
  effectiveGitHubRemoteHost,
  gitHubSshConfigHostAlias,
  parseGitHubRemoteIdentity,
  userlessScpHost
} from '../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../github/repositories/github-ssh-host-alias-resolution'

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

function formatSshUrlHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

function parseHttpEndpointHostPort(url: string): string | null {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    const hostname = parsed.hostname.toLowerCase()
    const normalizedHost = hostname === 'www.github.com' ? 'github.com' : hostname
    const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
    return `${normalizedHost}:${effectivePort}`
  } catch {
    return null
  }
}

function normalizeGitHubHostKey(host?: string): string {
  const normalized = host?.trim().toLowerCase() || 'github.com'
  return normalized === 'www.github.com' ? 'github.com' : normalized
}

async function expandSshAliasInRemoteUrl(
  remoteUrl: string | null,
  repoPath: string,
  localGitOptions?: LocalGitOptions
): Promise<string | null> {
  if (!remoteUrl) {
    return null
  }
  const sshUrl = userlessScpHost(remoteUrl) ? `git@${remoteUrl.trim()}` : remoteUrl
  const alias = gitHubSshConfigHostAlias(sshUrl)
  if (!alias) {
    return remoteUrl
  }
  const identity = parseGitHubRemoteIdentity(sshUrl)
  if (!identity) {
    return remoteUrl
  }
  const resolved = await resolveSshConfigHostname(alias, {
    repoPath,
    ...(localGitOptions?.wslDistro ? { wslDistro: localGitOptions.wslDistro } : {})
  })
  if (!resolved.resolved || !resolved.hostname) {
    return remoteUrl
  }
  const effectiveHost = effectiveGitHubRemoteHost(identity.host, resolved.hostname)
  return `ssh://${formatSshUrlHost(effectiveHost)}/${identity.owner}/${identity.repo}.git`
}

function collectSameHostGitHubTargets(args: {
  linkedRepo: GitHubRepositoryIdentity
  issueUrl?: string
  targetRemotes?: GitHubTargetRemoteUrls
  repo?: Pick<Repo, 'gitRemoteIdentity' | 'upstream'> | null
}): GitHubRepositoryIdentity[] {
  const { linkedRepo, issueUrl, targetRemotes, repo } = args
  const linkedHost = normalizeGitHubHostKey(linkedRepo.host)
  const issueEndpoint = issueUrl ? parseHttpEndpointHostPort(issueUrl) : null
  const seen = new Set<string>()
  const targets: GitHubRepositoryIdentity[] = []
  const addTarget = (candidate: GitHubRepositoryIdentity) => {
    if (normalizeGitHubHostKey(candidate.host) !== linkedHost) {
      return
    }
    const key = githubRepoIdentityKey(candidate)
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    targets.push(candidate)
  }

  const remoteUrls = [targetRemotes?.originUrl, targetRemotes?.upstreamUrl].filter(
    (url): url is string => typeof url === 'string' && url.trim().length > 0
  )
  const candidateUrls =
    remoteUrls.length > 0
      ? remoteUrls
      : repo?.gitRemoteIdentity?.remoteUrl
        ? [repo.gitRemoteIdentity.remoteUrl]
        : []

  let originIdentity: GitHubRepositoryIdentity | null = null
  let originEndpoint: string | null = null
  for (const remoteUrl of candidateUrls) {
    const remoteEndpoint = parseHttpEndpointHostPort(remoteUrl)
    const identity = parseGitHubRemoteIdentity(remoteUrl)
    if (
      !originIdentity &&
      identity &&
      (remoteUrl === targetRemotes?.originUrl ||
        (!targetRemotes?.originUrl && remoteUrl === repo?.gitRemoteIdentity?.remoteUrl))
    ) {
      originIdentity = identity
      originEndpoint = remoteEndpoint
    }
    if (!identity || (issueEndpoint && remoteEndpoint && issueEndpoint !== remoteEndpoint)) {
      continue
    }
    addTarget(identity)
  }

  if (repo?.upstream?.owner && repo.upstream.repo) {
    const explicitHost = repo.upstream.host?.trim()
    const upstreamHost = explicitHost || originIdentity?.host
    const endpointMatches =
      Boolean(explicitHost) || !issueEndpoint || !originEndpoint || issueEndpoint === originEndpoint
    if (upstreamHost && endpointMatches) {
      addTarget({ owner: repo.upstream.owner, repo: repo.upstream.repo, host: upstreamHost })
    }
  }

  return targets
}

async function matchesRenamedGitHubTargetRepository(args: {
  repoPath: string
  issueNumber: number
  linkedRepo: GitHubRepositoryIdentity
  issueUrl?: string
  targetRemotes?: GitHubTargetRemoteUrls
  repo?: Pick<Repo, 'gitRemoteIdentity' | 'upstream'> | null
  localGitOptions?: LocalGitOptions
}): Promise<boolean> {
  const { repoPath, issueNumber, linkedRepo, issueUrl, targetRemotes, repo, localGitOptions } = args
  const sameHostTargets = collectSameHostGitHubTargets({
    linkedRepo,
    issueUrl,
    targetRemotes,
    repo
  })
  if (sameHostTargets.length === 0) {
    return false
  }
  const read = (repository: GitHubRepositoryIdentity): Promise<IssueInfo | null> =>
    getGitHubIssue(repoPath, issueNumber, undefined, localGitOptions, repository).catch(() => null)
  const issue = await read(linkedRepo)
  const canonicalLinked = getGitHubIssueUrlRepository(issue?.url, issueNumber)
  const linkedKeys = new Set(
    [linkedRepo, ...(canonicalLinked ? [canonicalLinked] : [])].map(githubRepoIdentityKey)
  )
  if (sameHostTargets.some((target) => linkedKeys.has(githubRepoIdentityKey(target)))) {
    return true
  }
  if (!issue) {
    return false
  }
  for (const target of sameHostTargets) {
    const canonicalTarget = getGitHubIssueUrlRepository((await read(target))?.url, issueNumber)
    if (canonicalTarget && linkedKeys.has(githubRepoIdentityKey(canonicalTarget))) {
      return true
    }
  }
  return false
}

/** Resolve `{linkedIssue}` only when the linked GitHub issue belongs to this checkout's repository. */
export async function resolveSourceControlAiSameRepoLinkedIssue(args: {
  meta: PullRequestLinkedIssueMeta | null | undefined
  repoPath: string
  repoId?: string | null
  repo?: Pick<Repo, 'id' | 'gitRemoteIdentity' | 'upstream'> | null
  localGitOptions?: LocalGitOptions
}): Promise<number | null> {
  const { meta, repoPath, repoId, repo, localGitOptions } = args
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
  if (localMatch !== null) {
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
