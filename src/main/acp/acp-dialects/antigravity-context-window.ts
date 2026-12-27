import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { parseAntigravityLevelModelId } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import type { AcpDialect } from './acp-dialect'

const NEON_MODEL_WINDOW = 1_048_576
// agy sends Neon's model window but compacts within this budget (agy 1.5.29).
const NEON_DEFAULT_BUDGET = 512_000

export const antigravityContextWindow: NonNullable<AcpDialect['workingContextWindow']> = (
  launch,
  currentModel
) => {
  const env = resolveProviderChildEnv(launch, process.env)
  const overridden = Boolean(readEnvironmentVariable(env, 'AGY_CLI_AUTO_COMPACT_OVERRIDE'))
  return (reported) => {
    if (overridden || reported !== NEON_MODEL_WINDOW) {
      return reported
    }
    const model = currentModel() ?? ''
    const family = parseAntigravityLevelModelId(model)?.family ?? model
    return family === 'gemini-4-neon' ? NEON_DEFAULT_BUDGET : reported
  }
}
