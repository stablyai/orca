import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import {
  getRemoteUrlForRepo,
  githubRepoContext
} from '../../repositories/github-repository-identity'
import {
  parseGitHubRemoteIdentity,
  gitHubSshConfigHostAlias,
  effectiveGitHubRemoteHost
} from '../../repositories/github-remote-identity-parsing'
import type {
  GitHubRepositoryIdentity as OwnerRepo,
  GitHubRepositoryIdentity as GitHubApiRepository
} from '../../../../shared/github/repositories/repository-identity'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../../source-control/hosted-review-git-options'
import {
  getGitHubApiRepositoryForRemote,
  getOriginGitHubApiRepository
} from '../../repositories/github-api-repository-remote-probe'
import { githubRepositorySlugArg } from '../../repositories/github-repository-host'
import {
  resolveGitHubRepoExecution,
  type GitHubRepoExecOptions
} from '../../repositories/github-api-repository'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { isWslDistroNotRunningRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

import { withSharedRemoteUrlReads } from '../../../git/remotes/remote-url-probe'
import { isStableMissingGitRemoteError } from '../../../git/remotes/stable-missing-git-remote-error'
import {
  normalizeForgeWebHost,
  foldWwwHostAlias
} from '../../../../shared/git/remotes/git-remote-host-alias'

import { resolveSshConfigHostname } from '../../repositories/github-ssh-host-alias-resolution'
import { hostedReviewLocalGitOptionArgs, sameOwnerRepo } from './../github-exec-scope'
export async function getRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<GitHubApiRepository | null> {
  return getOriginGitHubApiRepository(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
}

/**
 * The slug a view reads to show or match the repo (the new-workspace dialog, link previews): it
 * never starts a stopped WSL distro (E9). A stopped distro answers unknown (null) before any Git,
 * and the read itself is background Git.
 */
export async function getRepoSlugForView(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<GitHubApiRepository | null> {
  const read = (): Promise<GitHubApiRepository | null> =>
    getRepoSlug(repoPath, connectionId, {
      ...options,
      localGitExecOptions: { ...options.localGitExecOptions, admissionTier: 'background' }
    })
  if (connectionId) {
    return read()
  }
  try {
    return await guardWslUncPathAccess(repoPath, read, {
      wslDistro: options.localGitExecOptions?.wslDistro
    })
  } catch (error) {
    if (isWslDistroNotRunningRefusal(error)) {
      return null
    }
    throw error
  }
}

export type RepoUpstreamProbe = {
  // Undefined is unavailable evidence, never a durable non-fork verdict.
  upstream: OwnerRepo | null | undefined
  origin: GitHubApiRepository | null
}

async function queryGitHubForkParent(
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
      const upstream = await getGitHubApiRepositoryForRemote(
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
