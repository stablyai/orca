import { join } from 'node:path'
import { hasStoredCodexSubscription } from '../../../codex-accounts/credentials/managed-codex-auth-readiness'
import { observeAgentStateFile } from '../codex-path-observation'
import { readCodexTopLevelModelProvider } from '../../structured/launch/codex-model-provider-config'
import { removeCodexTopLevelString } from '../toml/config-toml-top-level-string'

/**
 * Why: an OAuth-only managed home has no API key for a custom provider; mirroring the user's root
 * model_provider pin sends its ChatGPT token to that provider and fails every session (#16298).
 */
export function stripOAuthOnlyHomeModelProviderPin(
  config: string,
  runtimeHomePath: string
): string {
  return isOAuthOnlyCodexHome(runtimeHomePath) ? stripOAuthHomeModelProviderPin(config) : config
}

export function stripOAuthHomeModelProviderPin(config: string): string {
  const provider = readCodexTopLevelModelProvider(config)
  return provider !== null && provider !== 'openai'
    ? removeCodexTopLevelString(config, 'model_provider')
    : config
}

function isOAuthOnlyCodexHome(runtimeHomePath: string): boolean {
  const observation = observeAgentStateFile(join(runtimeHomePath, 'auth.json'))
  if (observation.kind !== 'present' || !hasStoredCodexSubscription(observation.value)) {
    return false
  }
  try {
    const auth: unknown = JSON.parse(observation.value)
    return isRecord(auth) && auth.OPENAI_API_KEY == null
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
