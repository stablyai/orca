import { findTopLevelTomlStringSetting } from '../../configuration/toml/config-toml-top-level-string'

// Only root model_provider pins every OAuth login; profile/provider-table keys are not global.
export function readCodexTopLevelModelProvider(config: string): string | null {
  return findTopLevelTomlStringSetting(config, 'model_provider')?.value ?? null
}
