import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import {
  withGitHubRepoExecution,
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from './github-repository-identity'

import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '../../../shared/github/repositories/repository-identity-key'
import { listCachedRemoteNames } from '../../git/remotes/remote-name-listing'

import { getGitHubForkParent } from './github-fork-parent'
import { isGitHubHostAuthenticated } from './github-enterprise-repository'
import { githubHostExecOptions } from './github-repository-host'
import {
  isValidGitHubApiRepository,
  type GitHubApiRepositoryResolution
} from './github-api-repository-validation'
import {
  getGitHubApiRepositoryForRemote,
  getOriginGitHubApiRepository
} from './github-api-repository-remote-probe'
export type GitHubRepoExecOptions = ReturnType<typeof ghRepoExecOptions> & {
  host?: string
  env?: NodeJS.ProcessEnv
}
export type GitHubRepoExecution = {
  ownerRepo: GitHubApiRepository | null
  ghOptions: GitHubRepoExecOptions
}

/** Hosted mirror of getIssueOwnerRepo: issues prefer `upstream` over `origin`. */
export async function getIssueGitHubApiRepository(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubApiRepository | null> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const originPromise = getOriginGitHubApiRepository(
      repoPath,
      connectionId,
      localGitOptions
    ).then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason: unknown) => ({ status: 'rejected' as const, reason })
    )
    const upstream = await getGitHubApiRepositoryForRemote(
      repoPath,
      'upstream',
      connectionId,
      localGitOptions
    )
    if (upstream) {
      return upstream
    }
    const origin = await originPromise
    if (origin.status === 'rejected') {
      throw origin.reason
    }
    return origin.value
  })
}

export type GitHubApiRepositoryCandidates = {
  candidates: GitHubApiRepository[]
  headRepo: GitHubApiRepository | null
}

async function getRepositoryCandidates(
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  { includeForkParent = false, requireVerifiedSshProbe = false } = {}
) {
  const probeOptions = { requireVerifiedSshProbe }
  const originPromise = getOriginGitHubApiRepository(
    repoPath,
    connectionId,
    localGitOptions,
    probeOptions
  ).then(
    (value) => ({ status: 'fulfilled' as const, value }),
    (reason: unknown) => ({ status: 'rejected' as const, reason })
  )
  const [upstream, originResult] = await Promise.all([
    getGitHubApiRepositoryForRemote(
      repoPath,
      'upstream',
      connectionId,
      localGitOptions,
      probeOptions
    ),
    originPromise
  ])
  if (originResult.status === 'rejected') {
    throw originResult.reason
  }
  const originCandidate = originResult.value
  const candidates = { originCandidate, upstreamCandidate: upstream }
  if (upstream || !includeForkParent || !originCandidate) {
    return candidates
  }
  const remotes = await listCachedRemoteNames(repoPath, connectionId, localGitOptions)
  // An unreadable or non-GitHub upstream is not evidence of an absent remote.
  if (!remotes?.includes('origin') || remotes.includes('upstream')) {
    return candidates
  }
  // A stand-in can list work items, but fork metadata belongs to the actual origin.
  const origin =
    remotes.length === 1
      ? originCandidate
      : await getGitHubApiRepositoryForRemote(
          repoPath,
          'origin',
          connectionId,
          localGitOptions,
          probeOptions
        )
  if (origin) {
    candidates.upstreamCandidate =
      (await getGitHubForkParent(
        origin,
        githubRepoContext(repoPath, connectionId, localGitOptions)
      )) ?? null
  }
  return candidates
}

export async function resolveGitHubApiRepositoryCandidates(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  { includeForkParent = false } = {}
): Promise<GitHubApiRepositoryCandidates> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const { originCandidate: origin, upstreamCandidate: upstream } = await getRepositoryCandidates(
      repoPath,
      connectionId,
      localGitOptions,
      { includeForkParent, requireVerifiedSshProbe: true }
    )
    const seen = new Set<string>()
    const candidates: GitHubApiRepository[] = []
    for (const candidate of [upstream, origin]) {
      if (!candidate) {
        continue
      }
      const key = githubRepoIdentityKey(candidate)
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      candidates.push(candidate)
    }
    return { candidates, headRepo: origin }
  })
}

export async function resolveGitHubWorkItemSources(
  repoPath: string,
  preference: IssueSourcePreference | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
) {
  const { originCandidate, upstreamCandidate } = await getRepositoryCandidates(
    repoPath,
    connectionId,
    localGitOptions,
    { includeForkParent: true }
  )
  return {
    originCandidate,
    upstreamCandidate,
    source: preference === 'origin' ? originCandidate : (upstreamCandidate ?? originCandidate),
    fellBack: preference === 'upstream' && upstreamCandidate === null && originCandidate !== null
  }
}

export async function resolveIssueGitHubApiRepositorySource(
  repoPath: string,
  preference: IssueSourcePreference | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
) {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    if (preference === 'origin') {
      return {
        source: await getOriginGitHubApiRepository(repoPath, connectionId, localGitOptions),
        fellBack: false
      }
    }
    return resolveGitHubWorkItemSources(repoPath, preference, connectionId, localGitOptions)
  })
}

export async function resolveGitHubApiRepository(
  repoPath: string,
  repository?: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubApiRepository | null> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    if (repository && !isValidGitHubApiRepository(repository)) {
      return null
    }
    if (repository?.host) {
      const host = repository.host.trim().toLowerCase()
      if (!host) {
        return null
      }
      if (isDefaultGitHubHost(host)) {
        return { ...repository, host }
      }
      // Verify supplied hosts against local auth inventory before giving them ambient Enterprise credentials.
      const authenticated = await isGitHubHostAuthenticated(
        host,
        repoPath,
        connectionId,
        localGitOptions
      )
      return authenticated ? { ...repository, host } : null
    }
    const originRepository = await getOriginGitHubApiRepository(
      repoPath,
      connectionId,
      localGitOptions
    )
    if (!repository) {
      return originRepository
    }
    // Older clients omit host; resolved origin supplies it for fork-base slugs on the same server.
    if (originRepository?.host) {
      return { ...repository, host: originRepository.host }
    }
    // Host-less calls could follow ambient GH_HOST; only resolved origin can supply the legacy host.
    return null
  })
}

export async function resolveGitHubRepoExecution(
  repoPath: string,
  repository?: GitHubApiRepositoryResolution,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  expectedGhAccount?: GhAccountBinding | null
): Promise<GitHubRepoExecution> {
  return withGitHubRepoExecution(
    repoPath,
    connectionId,
    localGitOptions,
    async () => {
      // Retain upstream-first issue resolution with the same host-pinned execution options.
      const requestedRepository = typeof repository === 'function' ? await repository() : repository
      // Preserve authoritative nulls instead of replacing them with origin.
      const ownerRepo =
        typeof repository === 'function' && !requestedRepository
          ? null
          : await resolveGitHubApiRepository(
              repoPath,
              requestedRepository,
              connectionId,
              localGitOptions
            )
      return {
        ownerRepo,
        ghOptions: {
          ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
          ...githubHostExecOptions(ownerRepo)
        }
      }
    },
    expectedGhAccount
  )
}
