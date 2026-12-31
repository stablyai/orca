import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  ghTokenEnvVarForHost,
  normalizeGhAccountBinding,
  type GhAccountBinding
} from '#shared/github/accounts/account-binding'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '#shared/github/repositories/repository-identity-key'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubTaskCacheState } from '#shared/github/work-items/github-task-cache-types'
import { isPlainRecord } from '#shared/validation/plain-record'

export type GitHubTaskCacheScopeInput = {
  host?: string
  ghAccount?: GhAccountBinding
  connectionId?: string | null
  wslDistro?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

export type GitHubTaskCacheKeyParts = {
  accountScope: string
  ownerRepo: GitHubRepositoryIdentity
  state: GitHubTaskCacheState
}

const inFlightHostsReads = new Map<string, Promise<string | null>>()

function normalizeHost(host: string | undefined): string {
  const trimmed = host?.trim().toLowerCase()
  return trimmed && !isDefaultGitHubHost(trimmed) ? trimmed : 'github.com'
}

function executionHostSegment(connectionId?: string | null, wslDistro?: string): string {
  const trimmedConnection = connectionId?.trim()
  if (trimmedConnection) {
    return `ssh:${encodeURIComponent(trimmedConnection)}`
  }
  const trimmedDistro = wslDistro?.trim().toLowerCase()
  if (trimmedDistro) {
    return `wsl:${encodeURIComponent(trimmedDistro)}`
  }
  return 'local'
}

function readEnvVar(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform
): string | undefined {
  const direct = env[name]
  if (typeof direct === 'string') {
    return direct
  }
  if (platform !== 'win32') {
    return undefined
  }
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted && typeof value === 'string') {
      return value
    }
  }
  return undefined
}

function resolveEnvTokenPair(
  host: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): [string, string] | null {
  const keys =
    ghTokenEnvVarForHost(host) === 'GH_TOKEN'
      ? (['GH_TOKEN', 'GITHUB_TOKEN'] as const)
      : (['GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'] as const)
  for (const key of keys) {
    const value = readEnvVar(env, key, platform)
    if (typeof value === 'string' && value.length > 0) {
      return [key, value]
    }
  }
  return null
}

function resolveGhHostsFilePath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const ghConfigDir = readEnvVar(env, 'GH_CONFIG_DIR', platform)?.trim()
  if (ghConfigDir) {
    return join(ghConfigDir, 'hosts.yml')
  }
  const xdgConfigHome = readEnvVar(env, 'XDG_CONFIG_HOME', platform)?.trim()
  if (xdgConfigHome) {
    return join(xdgConfigHome, 'gh', 'hosts.yml')
  }
  if (platform === 'win32') {
    const appData = readEnvVar(env, 'APPDATA', platform)?.trim()
    if (appData) {
      return join(appData, 'GitHub CLI', 'hosts.yml')
    }
    const userProfile = readEnvVar(env, 'USERPROFILE', platform)?.trim() || homedir()
    return join(userProfile, 'AppData', 'Roaming', 'GitHub CLI', 'hosts.yml')
  }
  const home = readEnvVar(env, 'HOME', platform)?.trim() || homedir()
  return join(home, '.config', 'gh', 'hosts.yml')
}

function readHostsFileCoalesced(hostsPath: string): Promise<string | null> {
  const existing = inFlightHostsReads.get(hostsPath)
  if (existing) {
    return existing
  }
  const task = readFile(hostsPath, 'utf8')
    .catch(() => null)
    .finally(() => {
      if (inFlightHostsReads.get(hostsPath) === task) {
        inFlightHostsReads.delete(hostsPath)
      }
    })
  inFlightHostsReads.set(hostsPath, task)
  return task
}

function extractActiveGhHostIdentity(
  rawYaml: string,
  host: string
): { user: string; token: string } | null {
  let parsed: unknown
  try {
    parsed = parseYaml(rawYaml)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed)) {
    return null
  }
  let hostEntry: Record<string, unknown> | null = null
  for (const [key, value] of Object.entries(parsed)) {
    if (key.trim().toLowerCase() === host && isPlainRecord(value)) {
      hostEntry = value
      break
    }
  }
  if (!hostEntry) {
    return null
  }
  const user = typeof hostEntry.user === 'string' ? hostEntry.user.trim() : ''
  let token = typeof hostEntry.oauth_token === 'string' ? hostEntry.oauth_token.trim() : ''
  if (!token && user && isPlainRecord(hostEntry.users)) {
    const userEntry = hostEntry.users[user]
    if (isPlainRecord(userEntry) && typeof userEntry.oauth_token === 'string') {
      token = userEntry.oauth_token.trim()
    }
  }
  if (!user && !token) {
    return null
  }
  return { user, token }
}

function shortDigest(value: string, length: number): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length)
}

/**
 * Partition cache keys by execution host, GitHub host, and resolved account identity so separate
 * accounts never see one another's private issues. Fails closed (returns null) when an unbound
 * repository's active account cannot be determined safely without blocking or spawning gh.
 */
export async function resolveGitHubTaskCacheAccountScope(
  input: GitHubTaskCacheScopeInput
): Promise<string | null> {
  const executionHost = executionHostSegment(input.connectionId, input.wslDistro)
  const binding = normalizeGhAccountBinding(input.ghAccount)
  if (binding) {
    return `bound:${executionHost}:${binding.host}:${encodeURIComponent(binding.user.toLowerCase())}`
  }

  const host = normalizeHost(input.host)
  const env = input.env ?? process.env
  const platform = input.platform ?? process.platform
  const envToken = resolveEnvTokenPair(host, env, platform)
  if (envToken) {
    const digest = shortDigest(JSON.stringify([executionHost, host, envToken[0], envToken[1]]), 24)
    return `env:${executionHost}:${host}:${digest}`
  }

  // Local gh hosts.yml does not govern remote SSH or WSL gh sessions; fail closed unless bound or token-scoped.
  if (executionHost !== 'local') {
    return null
  }

  const hostsPath = resolveGhHostsFilePath(env, platform)
  const rawYaml = await readHostsFileCoalesced(hostsPath)
  if (!rawYaml) {
    return null
  }
  const identity = extractActiveGhHostIdentity(rawYaml, host)
  if (!identity) {
    return null
  }
  const configDigest = shortDigest(hostsPath, 12)
  if (identity.user) {
    const tokenSuffix = identity.token ? `:${shortDigest(identity.token, 12)}` : ''
    return `gh-active:local:${host}:${configDigest}:${encodeURIComponent(identity.user.toLowerCase())}${tokenSuffix}`
  }
  return `gh-token:local:${host}:${configDigest}:${shortDigest(identity.token, 24)}`
}

export function buildGitHubTaskCacheKey(parts: GitHubTaskCacheKeyParts): string {
  return `${parts.accountScope}\u0000${githubRepoIdentityKey(parts.ownerRepo)}\u0000${parts.state}`
}
