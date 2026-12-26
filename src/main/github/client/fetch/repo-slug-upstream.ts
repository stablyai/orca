import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import {
  getRemoteUrlForRepo,
  githubRepoContext,
  type GitHubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import {
  parseGitHubRemoteIdentity,
  gitHubSshConfigHostAlias,
  effectiveGitHubRemoteHost,
  rawSshTransportHost,
  remoteUrlUsesSshTransport
} from '../../repositories/github-remote-identity-parsing'
import type {
  GitHubRepositoryIdentity as OwnerRepo,
  GitHubRepositoryIdentity as GitHubApiRepository
} from '../../../../shared/github/repositories/repository-identity'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../../source-control/hosted-review-git-options'
import { getGitHubApiRepositoryForRemote } from '../../repositories/github-api-repository-remote-probe'
import { githubRepositorySlugArg } from '../../repositories/github-repository-host'
import {
  resolveGitHubRepoExecution,
  type GitHubRepoExecOptions
} from '../../repositories/github-api-repository'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'

import { resolveOriginWithStandIn } from '../../../git/remotes/origin-stand-in-remote'
import { normalizeGitRemoteUrl } from '../../../../shared/git/remotes/git-remote-identity'
import { withSharedRemoteUrlReads } from '../../../git/remotes/remote-url-probe'
import { isStableMissingGitRemoteError } from '../../../git/remotes/stable-missing-git-remote-error'
import {
  normalizeForgeWebHost,
  foldWwwHostAlias
} from '../../../../shared/git/remotes/git-remote-host-alias'

import { resolveSshConfigHostname } from '../../repositories/github-ssh-host-alias-resolution'
import { hostedReviewLocalGitOptionArgs, sameOwnerRepo } from './../github-exec-scope'

/** Answers here are saved as project identity, so folding www would re-key a project and orphan its settings. */
async function isSavedAsWwwGitHubRemote(url: string, context: GitHubRepoContext): Promise<boolean> {
  if (!normalizeGitRemoteUrl(url)?.startsWith('www.github.com/')) {
    return false
  }
  if (!remoteUrlUsesSshTransport(url)) {
    return true
  }
  // An ssh config that maps www to github.com already saves these remotes as github.com.
  const { hostname } = await resolveSshConfigHostname(
    rawSshTransportHost(url) ?? 'www.github.com',
    context
  )
  return effectiveGitHubRemoteHost('www.github.com', hostname) !== 'github.com'
}

async function getRepositoryForSavedIdentity(
  repoPath: string,
  remoteName: string,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): Promise<GitHubApiRepository | null> {
  const repository = await getGitHubApiRepositoryForRemote(
    repoPath,
    remoteName,
    connectionId,
    localGitOptions
  )
  if (repository?.host !== 'github.com') {
    return repository
  }
  const context = githubRepoContext(repoPath, connectionId, localGitOptions)
  const url = await getRemoteUrlForRepo(context, remoteName).catch(() => null)
  return url && !(await isSavedAsWwwGitHubRemote(url, context)) ? repository : null
}

export async function getRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<GitHubApiRepository | null> {
  const localGitOptions = getHostedReviewLocalGitOptions(options)
  return withSharedRemoteUrlReads(() =>
    resolveOriginWithStandIn(repoPath, connectionId, localGitOptions, (remoteName) =>
      getRepositoryForSavedIdentity(repoPath, remoteName, connectionId, localGitOptions)
    )
  )
}

export type RepoUpstreamProbe = {
  // Undefined is unavailable evidence, never a durable non-fork verdict.
  upstream: OwnerRepo | null | undefined
  origin: GitHubApiRepository | null
}

/** Null means GitHub says origin is no fork; undefined means it gave no clear answer. */
export async function queryGitHubForkParent(
  origin: GitHubApiRepository,
  ghOptions: GitHubRepoExecOptions,
  signal?: AbortSignal
): Promise<OwnerRepo | null | undefined> {
  const timeoutSignal = abortSignalWithTimeout(signal, 10_000)
  let acquired = false
  try {
    await acquire(timeoutSignal)
    acquired = true
    const { stdout } = await ghExecFileAsync(
      ['repo', 'view', githubRepositorySlugArg(origin), '--json', 'isFork,parent'],
      { ...ghOptions, timeout: 10_000, signal: timeoutSignal }
    )
    const data = JSON.parse(stdout) as {
      isFork?: boolean
      parent?: { name?: string; owner?: { login?: string } } | null
    }
    if (data.isFork === false) {
      return null
    }
    const owner = data.parent?.owner?.login
    const repo = data.parent?.name
    return data.isFork === true &&
      typeof owner === 'string' &&
      owner.trim() &&
      typeof repo === 'string' &&
      repo.trim()
      ? { owner, repo, ...(origin.host ? { host: origin.host } : {}) }
      : undefined
  } finally {
    if (acquired) {
      release()
    }
  }
}

/** Authoritative GitHub parent lookup for origin without trusting the local upstream remote. */
export async function fetchGitHubForkParent(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions & { signal?: AbortSignal } = {}
): Promise<OwnerRepo | null> {
  try {
    const localGitOptions = hostedReviewLocalGitOptionArgs(options)[0] ?? {}
    const execution = await resolveGitHubRepoExecution(
      repoPath,
      undefined,
      connectionId,
      localGitOptions
    )
    if (!execution.ownerRepo) {
      return null
    }
    return (
      (await queryGitHubForkParent(execution.ownerRepo, execution.ghOptions, options.signal)) ??
      null
    )
  } catch {
    return null
  }
}

export async function probeRepoUpstream(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {},
  resolveParent = true
): Promise<RepoUpstreamProbe> {
  return withSharedRemoteUrlReads(async () => {
    let origin: GitHubApiRepository | null = null
    try {
      const localGitOptions = hostedReviewLocalGitOptionArgs(options)[0] ?? {}
      const context = githubRepoContext(repoPath, connectionId, localGitOptions)
      let url: string | null
      try {
        url = await getRemoteUrlForRepo(context, 'origin')
      } catch (error) {
        if (isStableMissingGitRemoteError(error)) {
          return { upstream: null, origin }
        }
        throw error
      }
      // An unserved remote host is not evidence of a missing origin.
      if (url === null) {
        return { upstream: undefined, origin }
      }
      const parsed = parseGitHubRemoteIdentity(url)
      if (!parsed) {
        return { upstream: null, origin }
      }
      if (await isSavedAsWwwGitHubRemote(url, context)) {
        return { upstream: undefined, origin }
      }
      let host = parsed.host
      let hostResolved = true
      const alias = gitHubSshConfigHostAlias(url)
      if (alias) {
        const resolved = await resolveSshConfigHostname(alias, context)
        if (resolved.resolved && resolved.hostname) {
          host = effectiveGitHubRemoteHost(host, resolved.hostname)
        } else {
          hostResolved = false
        }
      }
      const forgeHost = normalizeForgeWebHost(foldWwwHostAlias(host))
      if (hostResolved && (forgeHost === 'gitlab.com' || forgeHost === 'bitbucket.org')) {
        return { upstream: null, origin }
      }
      const execution = await resolveGitHubRepoExecution(
        repoPath,
        undefined,
        connectionId,
        localGitOptions
      )
      origin = execution.ownerRepo
      // Missing auth for an arbitrary custom host does not prove it is another forge.
      if (!origin || !resolveParent) {
        return { upstream: undefined, origin }
      }
      const upstream = await getRepositoryForSavedIdentity(
        repoPath,
        'upstream',
        connectionId,
        localGitOptions
      )
      if (upstream && !sameOwnerRepo(upstream, origin)) {
        return { upstream, origin }
      }
      return {
        upstream: await queryGitHubForkParent(origin, execution.ghOptions),
        origin
      }
    } catch {
      return { upstream: undefined, origin }
    }
  })
}

/** Compatibility callers receive null when optional metadata is unavailable. */
export async function getRepoUpstream(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<OwnerRepo | null> {
  return (await probeRepoUpstream(repoPath, connectionId, options)).upstream ?? null
}
