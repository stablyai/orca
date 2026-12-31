import { createHash } from 'node:crypto'
import {
  normalizeGhAccountBinding,
  type GhAccountBinding
} from '#shared/github/accounts/account-binding'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '#shared/github/repositories/repository-identity-key'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubTaskCacheState } from '#shared/github/work-items/github-task-cache-types'

const AUTH_SCOPE_ENV_KEYS = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GH_HOST',
  'GH_CONFIG_DIR'
] as const

type GitHubTaskCacheScopeInput = {
  host?: string
  ghAccount?: GhAccountBinding
  connectionId?: string | null
  wslDistro?: string
  env?: NodeJS.ProcessEnv
}

export type GitHubTaskCacheKeyParts = {
  accountScope: string
  ownerRepo: GitHubRepositoryIdentity
  state: GitHubTaskCacheState
}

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

/**
 * Partition cache keys by execution host, GitHub host, and account/auth environment so separate
 * accounts never see one another's private issues and raw credentials never touch disk.
 */
export function buildGitHubTaskCacheAccountScope(input: GitHubTaskCacheScopeInput): string {
  const executionHost = executionHostSegment(input.connectionId, input.wslDistro)
  const binding = normalizeGhAccountBinding(input.ghAccount)
  if (binding) {
    return `bound:${executionHost}:${binding.host}:${encodeURIComponent(binding.user.toLowerCase())}`
  }

  const host = normalizeHost(input.host)
  const env = input.env ?? process.env
  const authPairs: [string, string][] = []
  for (const key of AUTH_SCOPE_ENV_KEYS) {
    const value = env[key]
    if (typeof value === 'string' && value.length > 0) {
      authPairs.push([key, value])
    }
  }
  if (authPairs.length > 0) {
    const digest = createHash('sha256')
      .update(JSON.stringify([executionHost, host, authPairs]))
      .digest('hex')
      .slice(0, 24)
    return `env:${executionHost}:${host}:${digest}`
  }
  return `default:${executionHost}:${host}`
}

export function buildGitHubTaskCacheKey(parts: GitHubTaskCacheKeyParts): string {
  return `${parts.accountScope}\u0000${githubRepoIdentityKey(parts.ownerRepo)}\u0000${parts.state}`
}
