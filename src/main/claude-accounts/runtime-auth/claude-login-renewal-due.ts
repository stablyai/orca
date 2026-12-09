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
const RENEWAL_CACHE_LIMIT = 16
const renewalChecks = new Map<string, { validUntil: number; due: Promise<boolean> }>()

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

/** A helper run started now would renew this login, and Claude may exit before saving the
 *  rotated single-use refresh token. Only a user-started Claude run should renew it. */
export async function claudeLoginRenewalDue(
  env: NodeJS.ProcessEnv,
  now?: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (
    envValue(env, 'CLAUDE_CODE_OAUTH_TOKEN')?.trim() ||
    NON_RENEWING_PROVIDER_ENV.some((name) => enabled(envValue(env, name)))
  ) {
    return false
  }
  throwIfSignalAborted(signal)
  const configDir = envValue(env, 'CLAUDE_CONFIG_DIR')
  // The child resolves ~ from its own environment, which a command override may change.
  const home = envValue(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME') ?? homedir()
  const key = `${configDir ?? ''}\0${home}`
  const cached = renewalChecks.get(key)
  if (cached && (now ?? Date.now()) < cached.validUntil) {
    return waitForPromiseWithSignal(cached.due, signal)
  }

  const due = readClaudeOAuthCredentials({
    credentialsFileConfigDir: configDir ?? path.join(home, '.claude'),
    keychainConfigDir: configDir,
    batchKeychainAliases: true
  })
    .then(({ hasRefreshableCredentials, accessTokenExpiresAt, refreshTokenExpiresAt }) => {
      const checkedAt = now ?? Date.now()
      const renewalAt =
        hasRefreshableCredentials && accessTokenExpiresAt !== undefined
          ? accessTokenExpiresAt - CLAUDE_HELPER_RENEWAL_MARGIN_MS
          : undefined
      const refreshExpires = refreshTokenExpiresAt ?? Infinity
      if (renewalAt !== undefined && renewalAt <= checkedAt && checkedAt < refreshExpires) {
        return true
      }
      entry.validUntil =
        renewalAt === undefined || refreshExpires <= checkedAt
          ? checkedAt + UNKNOWN_LOGIN_TTL_MS
          : Math.min(renewalAt, refreshExpires)
      return false
    })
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
