import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'

// Claude renews at 5 minutes left; the extra margin covers the helper run itself.
export const CLAUDE_HELPER_RENEWAL_MARGIN_MS = 10 * 60_000

function configDirFrom(env: NodeJS.ProcessEnv): string | undefined {
  const key =
    process.platform === 'win32'
      ? Object.keys(env)
          .sort()
          .find((name) => name.toUpperCase() === 'CLAUDE_CONFIG_DIR')
      : 'CLAUDE_CONFIG_DIR'
  return (key && env[key]?.trim()) || undefined
}

/** A helper run started now would renew this login, and Claude may exit before saving the
 *  rotated single-use refresh token. Only a user-started Claude run should renew it. */
export async function claudeLoginRenewalDue(
  env: NodeJS.ProcessEnv,
  now = Date.now()
): Promise<boolean> {
  const configDir = configDirFrom(env)
  const login = await readClaudeOAuthCredentials(
    configDir ? { credentialsFileConfigDir: configDir, keychainConfigDir: configDir } : undefined
  )
  return (
    login.hasRefreshableCredentials &&
    login.accessTokenExpiresAt !== undefined &&
    login.accessTokenExpiresAt <= now + CLAUDE_HELPER_RENEWAL_MARGIN_MS &&
    (login.refreshTokenExpiresAt === undefined || login.refreshTokenExpiresAt > now)
  )
}
