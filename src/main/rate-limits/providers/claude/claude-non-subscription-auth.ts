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
import { parseCustomEndpointBaseUrl } from './claude-custom-endpoint-quota-parser'

// An OAuth token is a subscription login, which the fetch handles before this check.
const BILLING_ENV = [
  ...CLAUDE_NON_SUBSCRIPTION_ENV.filter((name) => name !== 'CLAUDE_CODE_OAUTH_TOKEN'),
  'CLAUDE_CODE_USE_FOUNDRY'
]

const CLOUD_BACKEND_ENV = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
] as const

const RELEVANT_ENV = [...new Set([...BILLING_ENV, 'ANTHROPIC_CUSTOM_HEADERS'])]
const RELEVANT_ENV_UPPER = new Set(RELEVANT_ENV.map((name) => name.toUpperCase()))

function collectRelevantEnv(
  target: Map<string, unknown>,
  env: Record<string, unknown>,
  isProcessEnv: boolean
): void {
  // Read only billing/endpoint/header keys directly instead of enumerating the full environment on every poll.
  if (isProcessEnv || process.platform !== 'win32') {
    for (const name of RELEVANT_ENV) {
      const value = env[name]
      if (value !== undefined) {
        target.set(name, value)
      }
    }
    return
  }
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase()
    if (RELEVANT_ENV_UPPER.has(upper) && value !== undefined) {
      target.set(upper, value)
    }
  }
}

export type ClaudeCustomEndpointConfig = {
  baseUrl: string
  apiKey: string
  configDir: string
}

export type ClaudeBillingAuthResolution = {
  isNonSubscription: boolean
  customEndpoint: ClaudeCustomEndpointConfig | null
}

/** Resolves whether Claude bills a non-subscription endpoint and extracts a custom Anthropic-compatible endpoint when configured. */
export async function resolveClaudeBillingAuth(
  configDir?: string
): Promise<ClaudeBillingAuthResolution> {
  // The router resolves CLAUDE_CONFIG_DIR from the login shell, as the Keychain lookup does.
  const userDir = getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env)
  const resolvedConfigDir = configDir || userDir || join(homedir(), '.claude')
  const configEnv: Record<string, string> = userDir ? { CLAUDE_CONFIG_DIR: userDir } : {}
  const [shellEnv, user, managed, globalConfig] = await Promise.all([
    // Cached only: a usage poll never starts shell work.
    hostShellEnvironment(true).catch(() => ({})),
    readClaudeSettingsFile(join(resolvedConfigDir, 'settings.json')),
    readClaudeSettingsFile(claudeManagedSettingsFile()),
    readClaudeGlobalConfig(configEnv)
  ])

  // Claude layers settings env over its launch env, managed settings last.
  const effective = new Map<string, unknown>()
  collectRelevantEnv(effective, process.env, true)
  for (const env of [shellEnv, user.env, managed.env]) {
    collectRelevantEnv(effective, env, false)
  }

  const hasApiKeyHelper = [user, managed, globalConfig ?? {}].some((settings) =>
    isSet(settings.apiKeyHelper)
  )
  let isNonSubscription = hasApiKeyHelper || isSet(globalConfig?.primaryApiKey)

  if (!isNonSubscription) {
    for (const name of BILLING_ENV) {
      const value = effective.get(name)
      if (typeof value === 'string' && (await inUse(name, value))) {
        isNonSubscription = true
        break
      }
    }
  }

  const customEndpoint = await resolveCustomEndpoint(
    effective,
    resolvedConfigDir,
    hasApiKeyHelper,
    inUse
  )
  return { isNonSubscription, customEndpoint }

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

function customHeadersOverrideAuth(effective: Map<string, unknown>): boolean {
  const raw = effective.get('ANTHROPIC_CUSTOM_HEADERS')
  if (typeof raw !== 'string' || !isSet(raw)) {
    return false
  }
  return raw.split(/\r?\n/u).some((line) => /^\s*(?:authorization|x-api-key)\s*:/iu.test(line))
}

async function resolveCustomEndpoint(
  effective: Map<string, unknown>,
  configDir: string,
  hasApiKeyHelper: boolean,
  inUse: (name: string, value: string) => Promise<boolean>
): Promise<ClaudeCustomEndpointConfig | null> {
  // Never probe Bedrock/Vertex/Foundry cloud backends as Anthropic-compatible quota relays.
  for (const name of CLOUD_BACKEND_ENV) {
    const value = effective.get(name)
    if (typeof value === 'string' && isTruthy(value)) {
      return null
    }
  }
  // Skip probing when custom headers override auth so inherited tokens are never disclosed.
  if (customHeadersOverrideAuth(effective)) {
    return null
  }
  const rawBaseUrl = effective.get('ANTHROPIC_BASE_URL')
  if (typeof rawBaseUrl !== 'string' || !isSet(rawBaseUrl)) {
    return null
  }
  const baseUrl = rawBaseUrl.trim()
  if (!parseCustomEndpointBaseUrl(baseUrl)) {
    return null
  }
  const rawAuthToken = effective.get('ANTHROPIC_AUTH_TOKEN')
  if (typeof rawAuthToken === 'string' && isSet(rawAuthToken)) {
    return { baseUrl, apiKey: rawAuthToken.trim(), configDir }
  }
  if (hasApiKeyHelper) {
    return null
  }
  const rawApiKey = effective.get('ANTHROPIC_API_KEY')
  if (typeof rawApiKey === 'string' && (await inUse('ANTHROPIC_API_KEY', rawApiKey))) {
    return { baseUrl, apiKey: rawApiKey.trim(), configDir }
  }
  return null
}

function isSet(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

// Claude turns its CLAUDE_CODE_USE_* switches on only for these values.
function isTruthy(value: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}
