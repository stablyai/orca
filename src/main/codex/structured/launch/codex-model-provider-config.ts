import { parse as parseToml } from 'smol-toml'
import { readCodexTopLevelString } from '../../configuration/toml/config-toml-top-level-string'
import { isPlainRecord } from '#shared/validation/plain-record'

// Codex's built-in non-OpenAI providers; config cannot opt them into OpenAI auth.
const BUILT_IN_PROVIDERS_WITHOUT_OPENAI_AUTH = new Set([
  'amazon-bedrock',
  'amazon-bedrock-runtime',
  'gcp',
  'ollama',
  'lmstudio'
])

/** Whether the root model_provider authenticates without an OpenAI API key or ChatGPT login. */
export function codexModelProviderSkipsOpenAiAuth(config: string): boolean {
  const provider = readCodexTopLevelModelProvider(config)
  if (!provider || provider === 'openai') {
    return false
  }
  if (BUILT_IN_PROVIDERS_WITHOUT_OPENAI_AUTH.has(provider)) {
    return true
  }
  const table = readProviderTable(config, provider)
  return table !== null && table.requires_openai_auth !== true
}

export function codexCustomProviderUsesOpenAiAuth(config: string, provider: string): boolean {
  if (BUILT_IN_PROVIDERS_WITHOUT_OPENAI_AUTH.has(provider)) {
    return false
  }
  const table = readProviderTable(config, provider)
  return (
    table?.requires_openai_auth === true &&
    table.env_key === undefined &&
    table.experimental_bearer_token === undefined &&
    table.auth === undefined &&
    table.aws === undefined
  )
}

/** The providers that run without an OpenAI login, each with the variable its key must be in, if any. */
export function codexProvidersRunningSignedOut(providers: unknown): Map<string, string | null> {
  const running = new Map<string, string | null>()
  for (const [id, table] of Object.entries(isPlainRecord(providers) ? providers : {})) {
    if (id === 'openai' || !isPlainRecord(table)) {
      continue
    }
    const { env_key: key, experimental_bearer_token: token } = table
    if (typeof key === 'string' && key.trim()) {
      running.set(id, key.trim())
    } else if (table.requires_openai_auth !== true || (typeof token === 'string' && token.trim())) {
      running.set(id, null)
    }
  }
  return running
}

function readProviderTable(config: string, provider: string): Record<string, unknown> | null {
  try {
    const providers = parseToml(config).model_providers
    const table = isPlainRecord(providers) ? providers[provider] : undefined
    return isPlainRecord(table) ? table : null
  } catch {
    return null
  }
}

// Only root model_provider pins every OAuth login; profile/provider-table keys are not global.
export function readCodexTopLevelModelProvider(config: string): string | null {
  return readCodexTopLevelString(config, 'model_provider')
}
