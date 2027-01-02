import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  isNonSubscriptionEnvInUse
} from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { isCustomAnthropicBaseUrl } from '../../../claude/structured/startup/claude-external-auth'
import { readClaudeGlobalConfig } from '../../../claude/configuration/claude-global-config'
import { claudeManagedSettingsFile } from '../../../claude/configuration/claude-managed-settings-file'
import { withoutRejectedClaudeApiKey } from '../../../claude/configuration/claude-rejected-api-key'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import { readClaudeSettingsFile } from './claude-settings-proxy'

// An OAuth token is a subscription login, which the fetch handles before this check.
// A Bedrock token bills only with CLAUDE_CODE_USE_BEDROCK, which is listed itself.
const BILLING_ENV = CLAUDE_NON_SUBSCRIPTION_ENV.filter(
  (name) => name !== 'CLAUDE_CODE_OAUTH_TOKEN' && name !== 'AWS_BEARER_TOKEN_BEDROCK'
)

export async function readClaudeAuthSources(
  configDir?: string,
  launchEnv?: Record<string, string>
) {
  // The router resolves CLAUDE_CONFIG_DIR from the login shell, as the Keychain lookup does.
  const userDir = launchEnv
    ? readUserClaudeConfigDir(launchEnv)
    : (getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env))
  const configEnv = launchEnv ?? (userDir ? { CLAUDE_CONFIG_DIR: userDir } : {})
  const [shellEnv, user, globalConfig] = await Promise.all([
    // Cached only: a usage poll never starts shell work.
    launchEnv ?? hostShellEnvironment(true).catch(() => ({})),
    readClaudeSettingsFile(
      join(configDir || userDir || join(homedir(), '.claude'), 'settings.json')
    ),
    readClaudeGlobalConfig(configEnv)
  ])
  const managedEnv =
    launchEnv ?? overlayEnvironmentVariables(process.env, shellEnv, process.platform)
  const managed = await readClaudeSettingsFile(claudeManagedSettingsFile(managedEnv))
  const hasKey =
    [user, managed, globalConfig ?? {}].some((settings) => isSet(settings.apiKeyHelper)) ||
    isSet(globalConfig?.primaryApiKey)
  return { configEnv, shellEnv, user, managed, hasKey }
}

async function readEffectiveClaudeAuthEnv(configDir?: string, launchEnv?: Record<string, string>) {
  const sources = await readClaudeAuthSources(configDir, launchEnv)
  // Claude layers settings env over its launch env, managed settings last.
  const effective = new Map<string, unknown>()
  for (const env of [
    launchEnv ? {} : process.env,
    sources.shellEnv,
    sources.user.env,
    sources.managed.env
  ]) {
    for (const [key, value] of Object.entries(env)) {
      // Windows env names ignore case.
      effective.set(process.platform === 'win32' ? key.toUpperCase() : key, value)
    }
  }
  return { ...sources, effective }
}

/** True when CLAUDE_CODE_OAUTH_TOKEN is set in Claude's effective launch/settings env. */
export async function claudeUsesOAuthTokenEnv(
  configDir?: string,
  launchEnv?: Record<string, string>
): Promise<boolean> {
  const { effective } = await readEffectiveClaudeAuthEnv(configDir, launchEnv)
  return isSet(effective.get('CLAUDE_CODE_OAUTH_TOKEN'))
}

/** True when Claude is set up to bill an API key or other endpoint, which has no subscription windows. */
export async function claudeUsesNonSubscriptionAuth(
  configDir?: string,
  launchEnv?: Record<string, string>
): Promise<boolean> {
  const { configEnv, hasKey, effective } = await readEffectiveClaudeAuthEnv(configDir, launchEnv)
  if (hasKey) {
    return true
  }
  for (const name of BILLING_ENV) {
    const value = effective.get(name)
    if (typeof value === 'string' && (await inUse(name, value))) {
      return true
    }
  }
  return false

  async function inUse(name: string, value: string): Promise<boolean> {
    if (name === 'ANTHROPIC_BASE_URL') {
      return isCustomAnthropicBaseUrl(value)
    }
    if (name !== 'ANTHROPIC_API_KEY') {
      return isNonSubscriptionEnvInUse(name, value)
    }
    // Claude skips an env API key the user declined; Orca's launches apply the same rule.
    const env = await withoutRejectedClaudeApiKey({ ...configEnv, ANTHROPIC_API_KEY: value })
    return isSet(env.ANTHROPIC_API_KEY)
  }
}

function isSet(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}
