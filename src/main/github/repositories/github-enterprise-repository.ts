import { codeHostReadExecutionScope as githubReadExecutionScope } from '../../source-control/code-host-read-execution-scope'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../source-control/hosted-review-git-options'
import {
  ghRepoExecOptions,
  getRemoteUrlForRepo,
  githubRepoContext,
  requiresVerifiedGitHubRemote,
  type GitHubRemoteIdentityProbeOptions,
  type LocalGitExecOptions
} from './github-repository-identity'
import {
  parseGitHubRemoteIdentity,
  effectiveGitHubRemoteHost,
  gitHubSshConfigHostAlias
} from './github-remote-identity-parsing'

import { resolveSshConfigHostname } from './github-ssh-host-alias-resolution'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { isStableMissingGitRemoteError } from '../../git/remotes/stable-missing-git-remote-error'
import { WslGitSkippedError } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { isWslDistroNotRunningRefusal } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { requireReachableGitRoute } from '../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../shared/execution-host/execution-host'
import { getPublicForgeProviderForHost } from '../../../shared/git/remotes/public-forge-host'
import {
  authenticatedHostFromInventory,
  normalizeGitHubHost,
  readGitHubHostAuthInventory
} from './github-host-auth-inventory'

export type GitHubEnterpriseRepoSlug = GitHubOwnerRepo & { host: string }

// Authenticated gh inventory identifies GitHub Enterprise hosts without claiming another forge's remote.
const HOST_AUTH_TTL_MS = 15 * 60_000
const HOST_AUTH_MISS_TTL_MS = 60_000
const HOST_AUTH_CACHE_MAX_ENTRIES = 512

type HostAuthCacheEntry = {
  authenticatedHost: string | null
  inventoryComplete: boolean
  expiresAt: number
}

const hostAuthCache = new Map<string, HostAuthCacheEntry>()
const hostAuthInFlight = new Map<string, Promise<HostAuthCacheEntry | undefined>>()

// Key connection-backed auth separately from same-path local repositories, even though gh runs locally.
function runtimeCacheKey(
  repoPath: string,
  connectionId?: string | null,
  wslDistro?: string
): string {
  if (connectionId) {
    return `connection:${connectionId}`
  }
  const resolvedDistro = wslDistro ?? parseWslPath(repoPath)?.distro
  return `local:${resolvedDistro?.toLowerCase() ?? 'host'}`
}

/** @internal - exposed for tests only */
export function _resetGitHubHostAuthCache(): void {
  hostAuthCache.clear()
  hostAuthInFlight.clear()
}

function pruneHostAuthCache(now: number): void {
  for (const [key, entry] of hostAuthCache) {
    if (entry.expiresAt <= now) {
      hostAuthCache.delete(key)
    }
  }
  while (hostAuthCache.size > HOST_AUTH_CACHE_MAX_ENTRIES) {
    const oldestKey = hostAuthCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    hostAuthCache.delete(oldestKey)
  }
}

export type GitHubHostAuthBatch = Map<string, ReturnType<typeof readGitHubHostAuthInventory>>

function createGitHubHostAuthLookup(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  batch?: GitHubHostAuthBatch
) {
  const inventories: GitHubHostAuthBatch = batch ?? new Map()
  const execOptions = ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions))
  const scope = `${runtimeCacheKey(repoPath, connectionId, localGitOptions.wslDistro)}\0${githubReadExecutionScope(execOptions)}`
  return async (host: string): Promise<HostAuthCacheEntry | undefined> => {
    const normalizedHost = normalizeGitHubHost(host)?.authority ?? host.trim().toLowerCase()
    const cacheKey = `${scope}\0${normalizedHost}`
    const now = Date.now()
    pruneHostAuthCache(now)
    const cached = hostAuthCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached
    }
    const inFlight = hostAuthInFlight.get(cacheKey)
    if (inFlight) {
      return inFlight
    }
    // Only the host that started a read may publish its result beyond this request.
    const reused = batch?.has(scope)
    const probe = (async () => {
      let inventory = inventories.get(scope)
      if (!inventory) {
        inventory = readGitHubHostAuthInventory(execOptions)
        inventories.set(scope, inventory)
      }
      const result = await inventory
      if (!result) {
        return undefined
      }
      const authenticatedHost = authenticatedHostFromInventory(host, result.hosts)
      // A partial inventory cannot prove that a different API port is unique.
      if (reused && !result.complete && authenticatedHost !== normalizedHost) {
        return undefined
      }
      const entry: HostAuthCacheEntry = {
        authenticatedHost,
        inventoryComplete: result.complete,
        expiresAt: Date.now() + (authenticatedHost ? HOST_AUTH_TTL_MS : HOST_AUTH_MISS_TTL_MS)
      }
      if (reused || (batch && !result.complete && !authenticatedHost)) {
        return entry
      }
      hostAuthCache.set(cacheKey, entry)
      pruneHostAuthCache(Date.now())
      return entry
    })()
    if (reused) {
      return probe
    }
    hostAuthInFlight.set(cacheKey, probe)
    try {
      return await probe
    } finally {
      if (hostAuthInFlight.get(cacheKey) === probe) {
        hostAuthInFlight.delete(cacheKey)
      }
    }
  }
}

async function resolveAuthenticatedGitHubHost(
  host: string,
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  batch?: GitHubHostAuthBatch
): Promise<string | null | undefined> {
  const owner = getPublicForgeProviderForHost(host)
  if (owner && owner !== 'github') {
    return null
  }
  const result = await createGitHubHostAuthLookup(
    repoPath,
    connectionId,
    localGitOptions,
    batch
  )(host)
  return result?.authenticatedHost
}

/** Keep the candidate when the runtime's auth inventory could not be read. */
export async function hasPossibleGitHubEnterpriseHost(
  hosts: ReadonlySet<string>,
  repoPath: string,
  localGitOptions: LocalGitExecOptions
): Promise<boolean> {
  if (hosts.size === 0) {
    return false
  }
  const lookup = createGitHubHostAuthLookup(repoPath, null, localGitOptions)
  for (const host of hosts) {
    const entry = await lookup(host)
    if (!entry?.inventoryComplete || entry.authenticatedHost) {
      return true
    }
  }
  return false
}

/** Match untrusted hosts against local auth inventory without passing them to gh or exposing ambient tokens. */
export async function isGitHubHostAuthenticated(
  host: string,
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<boolean> {
  return Boolean(
    await resolveAuthenticatedGitHubHost(host, repoPath, connectionId, localGitOptions)
  )
}

/** Safely validate a project-selected host without giving the untrusted host
 * to gh. Global project calls have no repository cwd, so they use native gh. */
export function isGitHubHostAuthenticatedForGlobalCli(host: string): Promise<boolean> {
  return isGitHubHostAuthenticated(host, '', 'project-host-validation')
}

/** Resolve authenticated custom GitHub hosts; github.com and unauthenticated other forges return null. */
export async function getEnterpriseGitHubRepoSlugForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {},
  probeOptions: GitHubRemoteIdentityProbeOptions = {}
): Promise<GitHubEnterpriseRepoSlug | null | undefined> {
  const localGitOptions = getHostedReviewLocalGitOptions(options)
  const context = githubRepoContext(repoPath, connectionId, localGitOptions)
  const requireVerifiedProbe = requiresVerifiedGitHubRemote(probeOptions, connectionId)
  if (requireVerifiedProbe) {
    requireReachableGitRoute(getConnectionExecutionHostId(connectionId))
  }
  let remoteUrl: string | null
  try {
    remoteUrl = await getRemoteUrlForRepo(context, remoteName)
  } catch (error) {
    if (requireVerifiedProbe && !isStableMissingGitRemoteError(error)) {
      throw error
    }
    // A stopped distro's refusal is unknown, not "no origin": callers must not cache it.
    if (error instanceof WslGitSkippedError || isWslDistroNotRunningRefusal(error)) {
      return undefined
    }
    return null
  }
  if (requireVerifiedProbe && !remoteUrl) {
    requireReachableGitRoute(getConnectionExecutionHostId(connectionId))
  }
  return remoteUrl
    ? getEnterpriseGitHubRepoSlugForRemoteUrl(
        repoPath,
        remoteUrl,
        connectionId,
        localGitOptions,
        probeOptions
      )
    : null
}

/** The authenticated custom GitHub host a remote URL names, such as a separate `pushurl`. */
export async function getEnterpriseGitHubRepoSlugForRemoteUrl(
  repoPath: string,
  remoteUrl: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  probeOptions: GitHubRemoteIdentityProbeOptions = {},
  batch?: GitHubHostAuthBatch
): Promise<GitHubEnterpriseRepoSlug | null | undefined> {
  const context = githubRepoContext(repoPath, connectionId, localGitOptions)
  const identity = parseGitHubRemoteIdentity(remoteUrl)
  if (!identity) {
    return null
  }
  let effectiveHost = identity.host
  const aliasHost = gitHubSshConfigHostAlias(remoteUrl)
  if (aliasHost) {
    const { hostname, resolved } = await resolveSshConfigHostname(aliasHost, context)
    if (!resolved || !hostname) {
      if (requiresVerifiedGitHubRemote(probeOptions, connectionId)) {
        throw new Error('Remote repository identity is unverifiable.')
      }
      const authenticatedLiteralHost = await resolveAuthenticatedGitHubHost(
        identity.host,
        repoPath,
        connectionId,
        localGitOptions,
        batch
      )
      return authenticatedLiteralHost
        ? { owner: identity.owner, repo: identity.repo, host: authenticatedLiteralHost }
        : undefined
    }
    effectiveHost = effectiveGitHubRemoteHost(identity.host, hostname)
  }
  if (effectiveHost === 'github.com') {
    return null
  }
  const authenticatedHost = await resolveAuthenticatedGitHubHost(
    effectiveHost,
    repoPath,
    connectionId,
    localGitOptions,
    batch
  )
  if (authenticatedHost === undefined) {
    return undefined
  }
  return authenticatedHost
    ? { owner: identity.owner, repo: identity.repo, host: authenticatedHost }
    : null
}

export async function getEnterpriseGitHubRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {},
  probeOptions: GitHubRemoteIdentityProbeOptions = {}
): Promise<GitHubEnterpriseRepoSlug | null | undefined> {
  return getEnterpriseGitHubRepoSlugForRemote(
    repoPath,
    'origin',
    connectionId,
    options,
    probeOptions
  )
}
