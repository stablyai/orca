import { invalidateQuietClaudeKeychainReads } from './keychain'
import { claudeBillingSettings } from '../../rate-limits/providers/claude/claude-billing-settings'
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
const NON_RENEWING_PROVIDER_ENV = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
]
let loginRevision = 0

export function invalidateClaudeLoginRenewalChecks(): void {
  loginRevision++
  invalidateQuietClaudeKeychainReads()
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
    keychainConfigDir:
      configDir && !path.isAbsolute(configDir) ? path.resolve(cwd, configDir) : configDir,
    forRenewalCheck: true
  }
}

// Bound the wait even when a mounted home stops answering.
export async function claudeHelperLoginProblem(
  env: NodeJS.ProcessEnv,
  cwd: string,
  signal?: AbortSignal
): Promise<string | null> {
  throwIfSignalAborted(signal)
  const deadline = AbortSignal.timeout(5_000)
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline
  const revision = loginRevision
  try {
    const problem = await waitForPromiseWithSignal(checkLogin(env, cwd, bounded), bounded)
    if (revision === loginRevision) {
      return problem
    }
  } catch {
    throwIfSignalAborted(signal)
  }
  return 'Could not verify the saved Claude sign-in.'
}

async function checkLogin(env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal) {
  const options = storedLogin(env, cwd)
  if (!options) {
    return null
  }
  const login = await readClaudeOAuthCredentials(options)
  throwIfSignalAborted(signal)
  if (login.unavailable) {
    return 'Could not verify the saved Claude sign-in.'
  }
  if (!login.token && !login.hasRefreshableCredentials) {
    const launchEnv = Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
    if (options.keychainConfigDir) {
      launchEnv.CLAUDE_CONFIG_DIR = options.keychainConfigDir
    }
    if (await claudeBillingSettings(options.credentialsFileConfigDir, launchEnv)) {
      return null
    }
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
