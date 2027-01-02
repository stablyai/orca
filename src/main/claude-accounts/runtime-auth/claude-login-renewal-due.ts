import { homedir } from 'node:os'
import path from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import {
  readClaudeOAuthCredentials,
  type ClaudeMcpOAuthEntry
} from '../../rate-limits/providers/claude/claude-oauth-credentials'

// Claude renews at 5 minutes left; the extra margin covers the helper run itself.
export const CLAUDE_HELPER_RENEWAL_MARGIN_MS = 10 * 60_000

// With these Claude never renews the stored login, so nothing is at risk.
const NON_RENEWING_PROVIDER_ENV = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']
const UNKNOWN_LOGIN_TTL_MS = 60_000
const MAX_LOGIN_TTL_MS = 5 * 60_000
const RENEWAL_CACHE_LIMIT = 16
export type ClaudeLoginCheck = {
  due: boolean
  expiresAt?: number
  /** Missing when the saved credentials could not be read or changed during the read. */
  mcpLogins?: readonly ClaudeMcpOAuthEntry[]
}
const renewalChecks = new Map<string, { validUntil: number; check: Promise<ClaudeLoginCheck> }>()
let loginRevision = 0

export function invalidateClaudeLoginRenewalChecks(): void {
  loginRevision++
  renewalChecks.clear()
}

export function observeClaudeCredentialChange(
  provider: string,
  previous: string | undefined,
  current: string
): void {
  if (provider === 'claude' && previous !== undefined && previous !== current) {
    invalidateClaudeLoginRenewalChecks()
  }
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key =
    process.platform === 'win32'
      ? Object.keys(env)
          .sort()
          .find((candidate) => candidate.toUpperCase() === name)
      : name
  // Paths stay literal: Claude keeps their whitespace.
  return (key && env[key]) || undefined
}

export function claudeLoginPaths(env: NodeJS.ProcessEnv, cwd?: string) {
  const config = envValue(env, 'CLAUDE_CONFIG_DIR')
  const home = envValue(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME') ?? homedir()
  return {
    // Claude hashes the literal spelling for Keychain, but opens files relative to the child.
    keychainConfigDir: config,
    configDir: cwd && config ? path.resolve(cwd, config) : config,
    home: cwd ? path.resolve(cwd, home) : home
  }
}

const enabled = (value: string | undefined): boolean =>
  ['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? '')

/** A helper run started now would renew this login, and Claude may exit before saving the
 *  rotated single-use refresh token. Only a user-started Claude run should renew it. */
export async function claudeLoginRenewalDue(
  env: NodeJS.ProcessEnv,
  now?: number,
  signal?: AbortSignal,
  cwd?: string
): Promise<boolean> {
  return claudeRenewsStoredLogin(env) && (await checkClaudeLogin(env, now, signal, cwd)).due
}

// With an API key or gateway token, auth status still renews the saved login.
export async function claudeAuthStatusRenewalDue(
  env: NodeJS.ProcessEnv,
  cwd: string,
  signal: AbortSignal
): Promise<boolean> {
  return (
    !enabled(envValue(env, 'CLAUDE_CODE_USE_FOUNDRY')) &&
    claudeLoginRenewalDue(env, undefined, signal, cwd)
  )
}

export function claudeRenewsStoredLogin(env: NodeJS.ProcessEnv): boolean {
  return !(
    envValue(env, 'CLAUDE_CODE_OAUTH_TOKEN')?.trim() ||
    NON_RENEWING_PROVIDER_ENV.some((name) => enabled(envValue(env, name)))
  )
}

/** The same risk for an MCP server's saved login. */
export function claudeMcpLoginRenewalDue(
  mcpLogins: readonly ClaudeMcpOAuthEntry[],
  server: { name: string; url: string }
): boolean {
  const renewsUntil = Date.now() + CLAUDE_HELPER_RENEWAL_MARGIN_MS
  return mcpLogins.some(
    ({ name, url, hasRefreshToken, expiresAt = 0 }) =>
      hasRefreshToken && name === server.name && url === server.url && expiresAt <= renewsUntil
  )
}

/** One cached credential read answers for the Claude login and its MCP logins. */
export async function checkClaudeLogin(
  env: NodeJS.ProcessEnv,
  now?: number,
  signal?: AbortSignal,
  cwd?: string,
  fresh = false,
  admit?: () => Promise<() => void>
): Promise<ClaudeLoginCheck> {
  throwIfSignalAborted(signal)
  const { configDir, keychainConfigDir, home } = claudeLoginPaths(env, cwd)
  const key = `${configDir ?? ''}\0${home}\0${keychainConfigDir ?? ''}`
  const cached = renewalChecks.get(key)
  if (cached && !fresh && (now ?? Date.now()) < cached.validUntil) {
    return waitForPromiseWithSignal(cached.check, signal)
  }

  const revision = loginRevision
  const release = admit && (await admit())
  const check = readClaudeOAuthCredentials({
    credentialsFileConfigDir: configDir ?? path.join(home, '.claude'),
    keychainConfigDir,
    launchEnv: async () => env,
    forRenewalCheck: true
  })
    .finally(release)
    .then(
      ({
        hasRefreshableCredentials,
        accessTokenExpiresAt,
        refreshTokenExpiresAt,
        mcpOAuthServers = [],
        unavailable,
        renewalUnknown
      }): ClaudeLoginCheck => {
        if (loginRevision !== revision || renewalUnknown) {
          return { due: true }
        }
        const checkedAt = now ?? Date.now()
        const renewalAt =
          hasRefreshableCredentials && accessTokenExpiresAt !== undefined
            ? accessTokenExpiresAt - CLAUDE_HELPER_RENEWAL_MARGIN_MS
            : undefined
        const refreshExpires = refreshTokenExpiresAt ?? Infinity
        const expiresAt = accessTokenExpiresAt
        if (renewalAt !== undefined && renewalAt <= checkedAt && checkedAt < refreshExpires) {
          return { due: true, expiresAt, ...(unavailable ? {} : { mcpLogins: mcpOAuthServers }) }
        }
        if (unavailable) {
          return { due: false }
        }
        entry.validUntil =
          renewalAt === undefined || refreshExpires <= checkedAt
            ? checkedAt + UNKNOWN_LOGIN_TTL_MS
            : Math.min(renewalAt, refreshExpires, checkedAt + MAX_LOGIN_TTL_MS)
        return { due: false, expiresAt, mcpLogins: mcpOAuthServers }
      }
    )
    .finally(() => {
      if (entry.validUntil === Infinity && renewalChecks.get(key) === entry) {
        renewalChecks.delete(key)
      }
    })
  const entry = { validUntil: Infinity, check }
  renewalChecks.delete(key)
  const oldest = renewalChecks.keys().next().value
  if (renewalChecks.size >= RENEWAL_CACHE_LIMIT && oldest !== undefined) {
    renewalChecks.delete(oldest)
  }
  renewalChecks.set(key, entry)
  return waitForPromiseWithSignal(check, signal)
}
