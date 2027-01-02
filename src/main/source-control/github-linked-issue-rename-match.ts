import { normalizeGitRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import type { GitHubTargetRemoteUrls } from '#shared/github/repositories/github-linked-issue-repo-match'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { Repo } from '#shared/repository/repo-types'
import { getGitHubIssueUrlRepository } from '#shared/worktree/github-issue-repository'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import { getIssue as getGitHubIssue } from '../github/issues/issues'
import {
  effectiveGitHubRemoteHost,
  gitHubSshConfigHostAlias,
  parseGitHubRemoteIdentity,
  userlessScpHost
} from '../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../github/repositories/github-ssh-host-alias-resolution'

type LocalGitOptions = Pick<GitRuntimeOptions, 'wslDistro' | 'admissionTier'>

const RENAME_VERDICT_CACHE_TTL_MS = 5 * 60_000
const RENAME_PARTIAL_MISS_CACHE_TTL_MS = 60_000
const RENAME_VERDICT_CACHE_MAX_ENTRIES = 256
const renameVerdictCache = new Map<string, { matched: boolean; expiresAt: number }>()

/** @internal - exposed for tests only */
export function _resetRenameVerdictCache(): void {
  renameVerdictCache.clear()
}

function pruneRenameVerdictCache(now: number): void {
  for (const [key, entry] of renameVerdictCache) {
    if (entry.expiresAt <= now) {
      renameVerdictCache.delete(key)
    }
  }
  while (renameVerdictCache.size > RENAME_VERDICT_CACHE_MAX_ENTRIES) {
    const oldestKey = renameVerdictCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    renameVerdictCache.delete(oldestKey)
  }
}

function formatSshUrlHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

function parseHttpOriginInfo(url: string): { host: string; endpoint: string } | null {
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
    const host = parsed.host.toLowerCase()
    return {
      host: host === 'www.github.com' ? 'github.com' : host,
      endpoint: `${normalizedHost}:${effectivePort}`
    }
  } catch {
    return null
  }
}

function normalizeGitHubHostKey(host?: string): string {
  const normalized = host?.trim().toLowerCase() || 'github.com'
  return normalized === 'www.github.com' ? 'github.com' : normalized
}

export async function expandSshAliasInRemoteUrl(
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

function resolveCandidateHttpOrigin(args: {
  remoteUrl: string
  usingMetadataFallback: boolean
  repo?: Pick<Repo, 'gitRemoteIdentity'> | null
}): {
  remoteHttp: { host: string; endpoint: string } | null
  webOrigin: { host: string; endpoint: string } | null
} {
  const remoteHttp = parseHttpOriginInfo(args.remoteUrl)
  const saved = args.repo?.gitRemoteIdentity
  const webOrigin =
    saved?.webOrigin &&
    (args.usingMetadataFallback ||
      args.remoteUrl === saved.remoteUrl ||
      normalizeGitRemoteUrl(args.remoteUrl) === saved.canonicalKey)
      ? parseHttpOriginInfo(saved.webOrigin)
      : null
  return { remoteHttp, webOrigin }
}

function collectSameHostGitHubTargets(args: {
  linkedRepo: GitHubRepositoryIdentity
  issueUrl?: string
  targetRemotes?: GitHubTargetRemoteUrls
  repo?: Pick<Repo, 'gitRemoteIdentity' | 'upstream'> | null
}): GitHubRepositoryIdentity[] {
  const { linkedRepo, issueUrl, targetRemotes, repo } = args
  const linkedHost = normalizeGitHubHostKey(linkedRepo.host)
  const issueEndpoint = issueUrl ? (parseHttpOriginInfo(issueUrl)?.endpoint ?? null) : null
  const seen = new Set<string>()
  const targets: GitHubRepositoryIdentity[] = []
  const addTarget = (candidate: GitHubRepositoryIdentity) => {
    if (normalizeGitHubHostKey(candidate.host) !== linkedHost) {
      return
    }
    const key = githubRepoIdentityKey(candidate)
    if (!seen.has(key)) {
      seen.add(key)
      targets.push(candidate)
    }
  }

  const remoteUrls = [targetRemotes?.originUrl, targetRemotes?.upstreamUrl].filter(
    (url): url is string => typeof url === 'string' && url.trim().length > 0
  )
  const usingMetadataFallback = remoteUrls.length === 0
  const candidateUrls = usingMetadataFallback
    ? repo?.gitRemoteIdentity?.remoteUrl
      ? [repo.gitRemoteIdentity.remoteUrl]
      : []
    : remoteUrls

  let originIdentity: GitHubRepositoryIdentity | null = null
  let originEndpoint: string | null = null
  for (const remoteUrl of candidateUrls) {
    const { remoteHttp, webOrigin } = resolveCandidateHttpOrigin({
      remoteUrl,
      usingMetadataFallback,
      repo
    })
    const remoteEndpoint = (remoteHttp ?? webOrigin)?.endpoint ?? null
    const parsed = parseGitHubRemoteIdentity(remoteUrl)
    const identity =
      parsed && !remoteHttp && webOrigin ? { ...parsed, host: webOrigin.host } : parsed
    if (
      !originIdentity &&
      identity &&
      (usingMetadataFallback || remoteUrl === targetRemotes?.originUrl)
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

export async function matchesRenamedGitHubTargetRepository(args: {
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
  const cacheKey = [
    repoPath,
    localGitOptions?.wslDistro ?? '',
    String(issueNumber),
    issueUrl ?? '',
    githubRepoIdentityKey(linkedRepo),
    sameHostTargets.map(githubRepoIdentityKey).sort().join(',')
  ].join('\0')
  const now = Date.now()
  pruneRenameVerdictCache(now)
  const cached = renameVerdictCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    return cached.matched
  }

  const read = async (repository: GitHubRepositoryIdentity) => {
    try {
      return {
        issue: await getGitHubIssue(repoPath, issueNumber, undefined, localGitOptions, repository),
        failed: false
      }
    } catch {
      return { issue: null, failed: true }
    }
  }
  const cacheVerdict = (matched: boolean, ttlMs: number) => {
    renameVerdictCache.set(cacheKey, { matched, expiresAt: Date.now() + ttlMs })
    pruneRenameVerdictCache(Date.now())
  }

  const linkedRead = await read(linkedRepo)
  // Do not cache transient or unreadable issue lookups so recovery succeeds on the next attempt.
  if (linkedRead.failed || !linkedRead.issue) {
    return false
  }
  const canonicalLinked = getGitHubIssueUrlRepository(linkedRead.issue.url, issueNumber)
  if (
    canonicalLinked &&
    sameHostTargets.some(
      (target) => githubRepoIdentityKey(target) === githubRepoIdentityKey(canonicalLinked)
    )
  ) {
    cacheVerdict(true, RENAME_VERDICT_CACHE_TTL_MS)
    return true
  }
  const linkedKeys = new Set(
    [linkedRepo, ...(canonicalLinked ? [canonicalLinked] : [])].map(githubRepoIdentityKey)
  )
  let anyTargetFailed = false
  let allTargetsAnswered = true
  for (const target of sameHostTargets) {
    const targetRead = await read(target)
    if (targetRead.failed) {
      anyTargetFailed = true
      continue
    }
    if (!targetRead.issue) {
      allTargetsAnswered = false
      continue
    }
    const canonicalTarget = getGitHubIssueUrlRepository(targetRead.issue.url, issueNumber)
    if (canonicalTarget && linkedKeys.has(githubRepoIdentityKey(canonicalTarget))) {
      cacheVerdict(true, RENAME_VERDICT_CACHE_TTL_MS)
      return true
    }
  }
  if (!anyTargetFailed) {
    cacheVerdict(
      false,
      allTargetsAnswered ? RENAME_VERDICT_CACHE_TTL_MS : RENAME_PARTIAL_MISS_CACHE_TTL_MS
    )
  }
  return false
}
