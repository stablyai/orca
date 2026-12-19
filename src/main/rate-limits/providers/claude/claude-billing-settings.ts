import { join } from 'node:path'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { readClaudeGlobalConfig } from '../../../claude/configuration/claude-global-config'
import { claudeManagedSettingsFile } from '../../../claude/configuration/claude-managed-settings-file'
import { withoutRejectedClaudeApiKey } from '../../../claude/configuration/claude-rejected-api-key'
import { readClaudeSettingsFile } from './claude-settings-proxy'
import { isAuthLikeCustomHeaders } from '../../../claude-accounts/runtime-auth/environment'

// An OAuth token is a subscription login, which the fetch handles before this check.
const BILLING_ENV = [
  ...CLAUDE_NON_SUBSCRIPTION_ENV.filter((name) => name !== 'CLAUDE_CODE_OAUTH_TOKEN'),
  'CLAUDE_CODE_USE_FOUNDRY'
]

const PROVIDER_ENV = BILLING_ENV.filter((name) => name.startsWith('CLAUDE_CODE_USE_'))
const AUTH_ENV = BILLING_ENV.filter((name) => !PROVIDER_ENV.includes(name))

export async function claudeBillingSettings(
  configDir: string,
  configEnv: Record<string, string>,
  usage?: { launchEnv?: Record<string, string>; shellEnv?: Promise<NodeJS.ProcessEnv> }
) {
  const launchEnv = usage ? usage.launchEnv : configEnv
  const [user, managed, inherited] = await Promise.all([
    readClaudeSettingsFile(join(configDir, 'settings.json')),
    readClaudeSettingsFile(claudeManagedSettingsFile(launchEnv)),
    usage?.shellEnv ?? launchEnv ?? {}
  ])
  // Claude layers settings env over its launch env, managed settings last.
  const effective = new Map<string, string>()
  for (const env of [launchEnv ? {} : process.env, inherited, user.env, managed.env]) {
    for (const [key, value] of Object.entries(env)) {
      // Windows env names ignore case.
      if (value !== undefined) {
        effective.set(process.platform === 'win32' ? key.toUpperCase() : key, value)
      }
    }
  }
  const usesProvider = PROVIDER_ENV.some((name) => isTruthy(effective.get(name) ?? ''))
  return { usesProvider, hasExternalAuth }

  async function hasExternalAuth(): Promise<boolean> {
    if (usesProvider) {
      return true
    }
    const globalConfig = await readClaudeGlobalConfig(configEnv)
    if (
      [user, managed, globalConfig ?? {}].some((settings) => isSet(settings.apiKeyHelper)) ||
      isSet(globalConfig?.primaryApiKey)
    ) {
      return true
    }
    if (!usage && isAuthLikeCustomHeaders(effective.get('ANTHROPIC_CUSTOM_HEADERS'))) {
      return true
    }
    for (const name of AUTH_ENV) {
      const value = effective.get(name)
      if (typeof value === 'string' && (await inUse(name, value))) {
        return true
      }
    }
    return false
  }

  async function inUse(name: string, value: string): Promise<boolean> {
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
