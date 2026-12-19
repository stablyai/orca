import { homedir } from 'node:os'
import path from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'

// Claude renews at 5 minutes left; the extra margin covers the helper run itself.
export const CLAUDE_HELPER_RENEWAL_MARGIN_MS = 10 * 60_000

// With these Claude never renews the stored login, so nothing is at risk.
const NON_RENEWING_PROVIDER_ENV = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']
const UNKNOWN_LOGIN_TTL_MS = 60_000
const MAX_LOGIN_TTL_MS = 5 * 60_000
const RENEWAL_CACHE_LIMIT = 16
const renewalChecks = new Map<string, { validUntil: number; due: Promise<boolean> }>()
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

const enabled = (value: string | undefined): boolean =>
  ['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? '')

function storedLogin(env: NodeJS.ProcessEnv, cwd: string) {
  if (
    envValue(env, 'CLAUDE_CODE_OAUTH_TOKEN')?.trim() ||
    NON_RENEWING_PROVIDER_ENV.some((name) => enabled(envValue(env, name)))
  ) {
    return null
  }
  const configDir = envValue(env, 'CLAUDE_CONFIG_DIR')
  // The child resolves ~ from its own environment, which a command override may change.
  const home = envValue(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME') ?? homedir()
  return {
    credentialsFileConfigDir: path.resolve(cwd, configDir ?? path.join(home, '.claude')),
    keychainConfigDir: configDir,
    forRenewalCheck: true
  }
}

// One-off launches need fresh evidence even if a picker cached a previous login.
export async function claudeHelperLoginProblem(
  env: NodeJS.ProcessEnv,
  cwd: string
): Promise<string | null> {
  const options = storedLogin(env, cwd)
  if (!options) {
    return null
  }
  const revision = loginRevision
  const login = await readClaudeOAuthCredentials(options)
  if (login.unavailable || revision !== loginRevision) {
    return 'Could not verify the saved Claude sign-in.'
  }
  if (
    login.source === 'none' &&
    (envValue(env, 'ANTHROPIC_API_KEY')?.trim() || envValue(env, 'ANTHROPIC_AUTH_TOKEN')?.trim())
  ) {
    return null
  }
  const now = Date.now()
  if (!login.token?.trim() || (login.refreshTokenExpiresAt ?? Infinity) <= now) {
    return 'Claude needs a sign-in.'
  }
  if (login.accessTokenExpiresAt === undefined) {
    return 'Could not verify when the Claude sign-in expires.'
  }
  if (login.accessTokenExpiresAt <= now + CLAUDE_HELPER_RENEWAL_MARGIN_MS) {
    return login.hasRefreshableCredentials
      ? 'Claude sign-in renewal is due.'
      : 'Claude needs a new sign-in.'
  }
  return null
}

/** A helper run started now would renew this login, and Claude may exit before saving the
 *  rotated single-use refresh token. Only a user-started Claude run should renew it. */
export async function claudeLoginRenewalDue(
  env: NodeJS.ProcessEnv,
  now?: number,
  signal?: AbortSignal
): Promise<boolean> {
  const options = storedLogin(env, process.cwd())
  if (!options) {
    return false
  }
  throwIfSignalAborted(signal)
  const key = `${options.keychainConfigDir ?? ''}\0${options.credentialsFileConfigDir}`
  const cached = renewalChecks.get(key)
  if (cached && (now ?? Date.now()) < cached.validUntil) {
    return waitForPromiseWithSignal(cached.due, signal)
  }

  const revision = loginRevision
  const due = readClaudeOAuthCredentials(options)
    .then(
      ({ hasRefreshableCredentials, accessTokenExpiresAt, refreshTokenExpiresAt, unavailable }) => {
        if (loginRevision !== revision) {
          return true
        }
        const checkedAt = now ?? Date.now()
        const renewalAt =
          hasRefreshableCredentials && accessTokenExpiresAt !== undefined
            ? accessTokenExpiresAt - CLAUDE_HELPER_RENEWAL_MARGIN_MS
            : undefined
        const refreshExpires = refreshTokenExpiresAt ?? Infinity
        if (renewalAt !== undefined && renewalAt <= checkedAt && checkedAt < refreshExpires) {
          return true
        }
        if (!unavailable) {
          entry.validUntil =
            renewalAt === undefined || refreshExpires <= checkedAt
              ? checkedAt + UNKNOWN_LOGIN_TTL_MS
              : Math.min(renewalAt, refreshExpires, checkedAt + MAX_LOGIN_TTL_MS)
        }
        return false
      }
    )
    .finally(() => {
      if (entry.validUntil === Infinity && renewalChecks.get(key) === entry) {
        renewalChecks.delete(key)
      }
    })
  const entry = { validUntil: Infinity, due }
  renewalChecks.delete(key)
  const oldest = renewalChecks.keys().next().value
  if (renewalChecks.size >= RENEWAL_CACHE_LIMIT && oldest !== undefined) {
    renewalChecks.delete(oldest)
  }
  renewalChecks.set(key, entry)
  return waitForPromiseWithSignal(due, signal)
}
