import { homedir } from 'node:os'
import { join } from 'node:path'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { claudeBillingSettings } from './claude-billing-settings'

/** True when Claude is set up to bill an API key or other endpoint, which has no subscription windows. */
export async function claudeUsesNonSubscriptionAuth(
  configDir?: string,
  launchEnv?: Record<string, string>
): Promise<boolean> {
  // The router resolves CLAUDE_CONFIG_DIR from the login shell, as the Keychain lookup does.
  const userDir = launchEnv
    ? readUserClaudeConfigDir(launchEnv)
    : (getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env))
  const configEnv = launchEnv ?? (userDir ? { CLAUDE_CONFIG_DIR: userDir } : {})
  const billing = await claudeBillingSettings(
    configDir || userDir || join(homedir(), '.claude'),
    configEnv,
    {
      launchEnv,
      shellEnv: launchEnv ? undefined : hostShellEnvironment(true).catch(() => ({}))
    }
  )
  return billing.hasExternalAuth()
}
