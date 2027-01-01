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
