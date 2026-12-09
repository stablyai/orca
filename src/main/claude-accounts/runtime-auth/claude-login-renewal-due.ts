import { homedir } from 'node:os'
import path from 'node:path'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'

// Claude renews at 5 minutes left; the extra margin covers the helper run itself.
export const CLAUDE_HELPER_RENEWAL_MARGIN_MS = 10 * 60_000

// With these set Claude never renews the stored login, so nothing is at risk.
const NON_RENEWING_AUTH_ENV = [
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX'
]

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key =
    process.platform === 'win32'
      ? Object.keys(env)
          .sort()
          .find((candidate) => candidate.toUpperCase() === name)
      : name
  return (key && env[key]?.trim()) || undefined
}

function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== '0' && value.toLowerCase() !== 'false'
}

/** A helper run started now would renew this login, and Claude may exit before saving the
 *  rotated single-use refresh token. Only a user-started Claude run should renew it. */
export async function claudeLoginRenewalDue(
  env: NodeJS.ProcessEnv,
  now = Date.now()
): Promise<boolean> {
  if (NON_RENEWING_AUTH_ENV.some((name) => isSet(envValue(env, name)))) {
    return false
  }
  const configDir = envValue(env, 'CLAUDE_CONFIG_DIR')
  // The child resolves ~ from its own environment, which a command override may change.
  const home = envValue(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME') ?? homedir()
  const login = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: configDir ?? path.join(home, '.claude'),
    keychainConfigDir: configDir
  })
  return (
    login.hasRefreshableCredentials &&
    login.accessTokenExpiresAt !== undefined &&
    login.accessTokenExpiresAt <= now + CLAUDE_HELPER_RENEWAL_MARGIN_MS &&
    (login.refreshTokenExpiresAt === undefined || login.refreshTokenExpiresAt > now)
  )
}
