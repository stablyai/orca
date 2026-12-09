import { homedir } from 'node:os'
import path from 'node:path'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'

// Claude renews at 5 minutes left; the extra margin covers the helper run itself.
export const CLAUDE_HELPER_RENEWAL_MARGIN_MS = 10 * 60_000

// With these Claude never renews the stored login, so nothing is at risk.
const NON_RENEWING_PROVIDER_ENV = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']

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
  now = Date.now()
): Promise<boolean> {
  if (
    envValue(env, 'CLAUDE_CODE_OAUTH_TOKEN')?.trim() ||
    NON_RENEWING_PROVIDER_ENV.some((name) => enabled(envValue(env, name)))
  ) {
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
