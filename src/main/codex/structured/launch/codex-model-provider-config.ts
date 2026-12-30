import { parseToml } from '#shared/toml/toml-parser'
import { readCodexTopLevelString } from '../../configuration/toml/config-toml-top-level-string'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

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
  // Codex defaults requires_openai_auth to false for [model_providers.<id>] tables.
  try {
    const providers = parseToml(config).model_providers
    const table = isPlainRecord(providers) ? providers[provider] : undefined
    return isPlainRecord(table) && table.requires_openai_auth !== true
  } catch {
    return false
  }
}

// Only root model_provider pins every OAuth login; profile/provider-table keys are not global.
export function readCodexTopLevelModelProvider(config: string): string | null {
  return readCodexTopLevelString(config, 'model_provider')
}
