import {
  withGitHubRepoExecution,
  getOwnerRepoForRemote,
  type GitHubRemoteIdentityProbeOptions,
  type LocalGitExecOptions
} from './github-repository-identity'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import { shouldProbeGitRemote } from '../../git/remotes/remote-name-listing'
import { resolveOriginWithStandIn } from '../../git/remotes/origin-stand-in-remote'
import { readCachedRemoteVerbose } from '../../git/remotes/remote-verbose-cache'
import { parseGitRemoteFetchUrls } from '../../../shared/git/remotes/git-remote-url-index'
import { githubRepoIdentityKey } from '../../../shared/github/repositories/repository-identity-key'

import {
  getEnterpriseGitHubRepoSlug,
  getEnterpriseGitHubRepoSlugForRemote,
  getEnterpriseGitHubRepoSlugForRemoteUrl
} from './github-enterprise-repository'
import { classifyGitHubOwnerRepoFromRemoteUrl } from './github-ssh-host-alias-resolution'
import { parseGitHubRemoteIdentity } from './github-remote-identity-parsing'
import {
  githubApiRepositoryProbeCacheKey,
  resolveGitHubApiRepositoryProbe
} from './github-api-repository-probe'

const ORIGIN_REPO_CACHE_TTL_MS = 30_000
const ORIGIN_REPO_CACHE_MAX_ENTRIES = 512
const originRepoCache = new Map<string, { value: GitHubApiRepository | null; expiresAt: number }>()
const originRepoInFlight = new Map<string, Promise<GitHubApiRepository | null>>()

/** @internal - exposed for tests only */
export function _resetOriginGitHubApiRepositoryCache(): void {
  originRepoCache.clear()
  originRepoInFlight.clear()
}

function pruneOriginRepoCache(now: number): void {
  for (const [key, entry] of originRepoCache) {
    if (entry.expiresAt <= now) {
      originRepoCache.delete(key)
    }
  }
  while (originRepoCache.size > ORIGIN_REPO_CACHE_MAX_ENTRIES) {
    const oldestKey = originRepoCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    originRepoCache.delete(oldestKey)
  }
}

/** Resolve this remote exactly; auth-gate Enterprise hosts so other forges cannot route to GitHub. */
export async function getGitHubApiRepositoryForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  probeOptions: GitHubRemoteIdentityProbeOptions = {}
): Promise<GitHubApiRepository | null> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    if (!connectionId && probeOptions.remoteSnapshot) {
      const url = probeOptions.remoteSnapshot.urls.get(remoteName)
      return url
        ? getGitHubApiRepositoryForRemoteUrl(repoPath, url, connectionId, localGitOptions, true)
        : null
    }
    // Why: skip remotes the listing says are absent; origin stays unconditional so its absence is definitive.
    if (
      remoteName !== 'origin' &&
      !(await shouldProbeGitRemote(repoPath, remoteName, connectionId, localGitOptions))
    ) {
      return null
    }
    // Generic PR resolution prefers upstream; this entry point must honor the selected remote.
    const verification = probeOptions.requireVerifiedProbe
      ? 'all'
      : probeOptions.requireVerifiedSshProbe
        ? 'ssh'
        : 'none'
    const verifiedIdentityArgs = verification === 'none' ? [] : ([probeOptions] as const)
    const ownerRepo = await getOwnerRepoForRemote(
      repoPath,
      remoteName,
      connectionId,
      localGitOptions,
      ...verifiedIdentityArgs
    )
    if (ownerRepo) {
      return { ...ownerRepo, host: 'github.com' }
    }
    const cacheKey = githubApiRepositoryProbeCacheKey(
      repoPath,
      remoteName,
      connectionId,
      localGitOptions,
      verification
    )
    const now = Date.now()
    pruneOriginRepoCache(now)
    // A verified issue-source lookup must see a changed remote even within the identity TTL.
    const cached = verification === 'all' ? undefined : originRepoCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached.value
    }
    const inFlight = originRepoInFlight.get(cacheKey)
    if (inFlight) {
      return inFlight
    }
    const probe = (async () => {
      const enterpriseOptions =
        Object.keys(localGitOptions).length > 0 ? { localGitExecOptions: localGitOptions } : {}
      const slug =
        remoteName === 'origin'
          ? await getEnterpriseGitHubRepoSlug(
              repoPath,
              connectionId,
              enterpriseOptions,
              ...verifiedIdentityArgs
            )
          : await getEnterpriseGitHubRepoSlugForRemote(
              repoPath,
              remoteName,
              connectionId,
              enterpriseOptions,
              ...verifiedIdentityArgs
            )
      // Undefined means auth inventory was unreadable; do not cache transient probe failures.
      if (verification !== 'all' && slug !== undefined) {
        originRepoCache.set(cacheKey, {
          value: slug,
          expiresAt: Date.now() + ORIGIN_REPO_CACHE_TTL_MS
        })
        pruneOriginRepoCache(Date.now())
      }
      return resolveGitHubApiRepositoryProbe(slug, verification !== 'none')
    })()
    originRepoInFlight.set(cacheKey, probe)
    try {
      return await probe
    } finally {
      if (originRepoInFlight.get(cacheKey) === probe) {
        originRepoInFlight.delete(cacheKey)
      }
    }
  })
}

/** The repo origin names; a project whose origin is missing or a local path reads its stand-in remote. */
export async function getOriginGitHubApiRepository(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  probeOptions: GitHubRemoteIdentityProbeOptions = {}
): Promise<GitHubApiRepository | null> {
  return resolveOriginWithStandIn(
    repoPath,
    connectionId,
    {
      ...localGitOptions,
      requireVerifiedProbe: probeOptions.requireVerifiedProbe,
      standIn: probeOptions.remoteSnapshot?.standIn
    },
    (name) =>
      getGitHubApiRepositoryForRemote(repoPath, name, connectionId, localGitOptions, probeOptions)
  )
}

/** The remote naming this repository: origin, else upstream, else any other, else null. */
export async function findGitHubRemoteNameForRepository(
  repoPath: string,
  repository: GitHubApiRepository,
  localGitOptions: LocalGitExecOptions = {}
): Promise<string | null> {
  const wanted = githubRepoIdentityKey(repository)
  const isWantedRemote = async (remoteName: string): Promise<boolean> => {
    const found = await getGitHubApiRepositoryForRemote(repoPath, remoteName, null, localGitOptions)
    return found !== null && githubRepoIdentityKey(found) === wanted
  }
  for (const remoteName of ['origin', 'upstream']) {
    if (await isWantedRemote(remoteName)) {
      return remoteName
    }
  }
  const { wslDistro, admissionTier } = localGitOptions
  const verbose = await readCachedRemoteVerbose(repoPath, { wslDistro, admissionTier }).catch(
    () => ''
  )
  const wantedPath = githubRepoIdentityKey({ owner: repository.owner, repo: repository.repo })
  for (const [remoteName, url] of parseGitRemoteFetchUrls(verbose)) {
    // Only a remote with this owner/repo is worth resolving its host.
    const identity = parseGitHubRemoteIdentity(url)
    if (
      identity &&
      githubRepoIdentityKey({ owner: identity.owner, repo: identity.repo }) === wantedPath &&
      (await isWantedRemote(remoteName))
    ) {
      return remoteName
    }
  }
  return null
}

/** A remote URL's repository, for URLs no remote name resolves to (a separate `pushurl`). */
export async function getGitHubApiRepositoryForRemoteUrl(
  repoPath: string,
  remoteUrl: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  verified = false
): Promise<GitHubApiRepository | null> {
  const github = await classifyGitHubOwnerRepoFromRemoteUrl(
    remoteUrl,
    {
      repoPath,
      connectionId,
      ...(localGitOptions.wslDistro ? { wslDistro: localGitOptions.wslDistro } : {})
    },
    verified ? Date.now() : 0
  )
  if (github.kind === 'github') {
    return { ...github.ownerRepo, host: 'github.com' }
  }
  if (verified && github.kind === 'indeterminate') {
    throw new Error('Remote repository identity is unverifiable.')
  }
  const slug = await getEnterpriseGitHubRepoSlugForRemoteUrl(
    repoPath,
    remoteUrl,
    connectionId,
    localGitOptions,
    { requireVerifiedProbe: verified }
  )
  return resolveGitHubApiRepositoryProbe(slug, verified)
}
