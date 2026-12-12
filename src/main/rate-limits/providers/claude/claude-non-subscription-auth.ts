import { homedir } from 'node:os'
import { join } from 'node:path'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { readClaudeGlobalConfig } from '../../../claude/configuration/claude-global-config'
import { claudeManagedSettingsFile } from '../../../claude/configuration/claude-managed-settings-file'
import { withoutRejectedClaudeApiKey } from '../../../claude/configuration/claude-rejected-api-key'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { readClaudeSettingsFile } from './claude-settings-proxy'

// Auth/cloud env vars that outrank CLAUDE_CODE_OAUTH_TOKEN and have no subscription windows.
const DEFINITIVE_BILLING_ENV = [
  ...CLAUDE_NON_SUBSCRIPTION_ENV.filter(
    (name) => name !== 'CLAUDE_CODE_OAUTH_TOKEN' && name !== 'ANTHROPIC_BASE_URL'
  ),
  'CLAUDE_CODE_USE_FOUNDRY'
]

export type ClaudeSystemAuthOverride = 'oauth-token' | 'non-subscription'

/** Detects system-default Claude auth configured via env/settings outside Keychain or credentials.json. */
export async function detectClaudeSystemAuthOverride(
  configDir?: string
): Promise<ClaudeSystemAuthOverride | null> {
  // The router resolves CLAUDE_CONFIG_DIR from the login shell, as the Keychain lookup does.
  const userDir = getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env)
  const configEnv: Record<string, string> = userDir ? { CLAUDE_CONFIG_DIR: userDir } : {}
  const [shellEnv, user, managed, globalConfig] = await Promise.all([
    // Cached only: a usage poll never starts shell work.
    hostShellEnvironment(true).catch(() => ({})),
    readClaudeSettingsFile(
      join(configDir || userDir || join(homedir(), '.claude'), 'settings.json')
    ),
    readClaudeSettingsFile(claudeManagedSettingsFile()),
    readClaudeGlobalConfig(configEnv)
  ])
  if (
    [user, managed, globalConfig ?? {}].some((settings) => isSet(settings.apiKeyHelper)) ||
    isSet(globalConfig?.primaryApiKey)
  ) {
    return 'non-subscription'
  }
  // Claude layers settings env over its launch env, managed settings last.
  const effective = new Map<string, unknown>()
  for (const env of [process.env, shellEnv, user.env, managed.env]) {
    for (const [key, value] of Object.entries(env)) {
      // Windows env names ignore case.
      effective.set(process.platform === 'win32' ? key.toUpperCase() : key, value)
    }
  }
  for (const name of DEFINITIVE_BILLING_ENV) {
    const value = effective.get(name)
    if (typeof value === 'string' && (await inUse(name, value))) {
      return 'non-subscription'
    }
  }
  if (isSet(effective.get('CLAUDE_CODE_OAUTH_TOKEN'))) {
    return 'oauth-token'
  }
  if (isSet(effective.get('ANTHROPIC_BASE_URL'))) {
    return 'non-subscription'
  }
  return null

  async function inUse(name: string, value: string): Promise<boolean> {
    if (name.startsWith('CLAUDE_CODE_USE_')) {
      return isTruthy(value)
    }
    if (name !== 'ANTHROPIC_API_KEY') {
      return isSet(value)
    }
    // Claude skips an env API key the user declined; Orca's launches apply the same rule.
    const env = await withoutRejectedClaudeApiKey({ ...configEnv, ANTHROPIC_API_KEY: value })
    return isSet(env.ANTHROPIC_API_KEY)
  }
}

function isSet(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

// Claude turns its CLAUDE_CODE_USE_* switches on only for these values.
function isTruthy(value: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}
