import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import { commandExecFileAsync } from '../../git/command-runner/process-capture/command-exec-file'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import {
  parseSshGOutput,
  resolveWithSshG,
  type SshResolvedConfig
} from '../../ssh/config/ssh-g-config-resolution'
import {
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname
} from './github-remote-identity-parsing'

/** `indeterminate` means SSH alias expansion failed and must remain retryable. */
type GitHubOwnerRepoResolution =
  | { kind: 'github'; ownerRepo: GitHubOwnerRepo }
  | { kind: 'not-github'; cacheWithGitConfigSignature: boolean }
  | { kind: 'indeterminate' }

const SSH_HOSTNAME_CACHE_TTL_MS = 60_000
const SSH_HOSTNAME_FAILURE_CACHE_TTL_MS = 5_000
const SSH_HOSTNAME_CACHE_MAX = 256
const SSH_G_TIMEOUT_MS = 5_000

export type SshConfigResolutionContext = {
  repoPath: string
  connectionId?: string | null
  wslDistro?: string
}

type SshHostnameResolution = {
  hostname: string | null
  resolved: boolean
  port?: number
}

type SshHostnameCacheEntry = SshHostnameResolution & { startedAt: number; expiresAt: number }

const sshHostnameCache = new Map<string, SshHostnameCacheEntry>()
const sshHostnameInFlight = new Map<string, Promise<SshHostnameCacheEntry>>()

function pruneSshHostnameCache(now: number): void {
  for (const [key, entry] of sshHostnameCache) {
    if (entry.expiresAt <= now) {
      sshHostnameCache.delete(key)
    }
  }
  while (sshHostnameCache.size > SSH_HOSTNAME_CACHE_MAX) {
    const oldest = sshHostnameCache.keys().next().value
    if (oldest === undefined) {
      return
    }
    sshHostnameCache.delete(oldest)
  }
}

function sshRuntimeCacheKey(context: SshConfigResolutionContext): string {
  if (context.connectionId) {
    return `ssh:${context.connectionId}`
  }
  const distro = context.wslDistro ?? parseWslPath(context.repoPath)?.distro
  return `local:${distro?.toLowerCase() ?? 'host'}`
}

async function resolveSshConfigInRuntime(
  host: string,
  context: SshConfigResolutionContext
): Promise<SshResolvedConfig | null> {
  if (context.connectionId) {
    return null
  }

  const wslDistro = context.wslDistro ?? parseWslPath(context.repoPath)?.distro
  if (!wslDistro) {
    return resolveWithSshG(host)
  }
  try {
    const { stdout } = await commandExecFileAsync('ssh', ['-G', '--', host], {
      cwd: context.repoPath,
      timeout: SSH_G_TIMEOUT_MS,
      wslDistro
    })
    return parseSshGOutput(stdout)
  } catch {
    return null
  }
}

/** Resolve OpenSSH Host → HostName and Port in the repository runtime. */
export async function resolveSshConfigHostname(
  host: string,
  context: SshConfigResolutionContext = { repoPath: '' },
  notBefore = 0
): Promise<SshHostnameResolution> {
  const cacheKey = `${sshRuntimeCacheKey(context)}\0${host}`
  const now = Date.now()
  const since = Math.min(now, notBefore)
  pruneSshHostnameCache(now)
  const cached = sshHostnameCache.get(cacheKey)
  if (cached && cached.expiresAt > now && cached.startedAt >= since) {
    return cached
  }
  const inFlight = sshHostnameInFlight.get(cacheKey)
  if (inFlight) {
    const entry = await inFlight
    return entry.startedAt >= since ? entry : resolveSshConfigHostname(host, context, since)
  }
  const probe = (async (): Promise<SshHostnameCacheEntry> => {
    const config = await resolveSshConfigInRuntime(host, context)
    const hostname = config?.hostname.trim() || null
    const resolved = hostname !== null
    const entry: SshHostnameCacheEntry = {
      hostname,
      resolved,
      port: config?.port,
      startedAt: now,
      expiresAt:
        Date.now() + (resolved ? SSH_HOSTNAME_CACHE_TTL_MS : SSH_HOSTNAME_FAILURE_CACHE_TTL_MS)
    }
    sshHostnameCache.set(cacheKey, entry)
    pruneSshHostnameCache(Date.now())
    return entry
  })()
  sshHostnameInFlight.set(cacheKey, probe)
  try {
    return await probe
  } finally {
    if (sshHostnameInFlight.get(cacheKey) === probe) {
      sshHostnameInFlight.delete(cacheKey)
    }
  }
}

/** Resolve github.com identity without rewriting the Git transport URL. */
export async function classifyGitHubOwnerRepoFromRemoteUrl(
  remoteUrl: string,
  context: SshConfigResolutionContext = { repoPath: '' },
  notBefore = 0
): Promise<GitHubOwnerRepoResolution> {
  const direct = parseGitHubOwnerRepo(remoteUrl)
  if (direct) {
    return { kind: 'github', ownerRepo: direct }
  }
  const aliasHost = gitHubSshConfigHostAlias(remoteUrl)
  if (!aliasHost) {
    return { kind: 'not-github', cacheWithGitConfigSignature: true }
  }
  const { hostname, resolved } = await resolveSshConfigHostname(aliasHost, context, notBefore)
  if (!resolved || !hostname) {
    return { kind: 'indeterminate' }
  }
  const ownerRepo = parseGitHubOwnerRepoWithResolvedSshHostname(remoteUrl, hostname)
  return ownerRepo
    ? { kind: 'github', ownerRepo }
    : { kind: 'not-github', cacheWithGitConfigSignature: false }
}
