import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { parseAntigravityLevelModelId } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import type { AcpDialect } from './acp-dialect'

const MODEL_WINDOW_1M = 1_048_576
// agy sends the 1M model window over ACP but compacts these Gemini families within 512K by default.
const DEFAULT_WORKING_BUDGET = 512_000

const BUDGET_512K_FAMILIES = new Set([
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-helium',
  'gemini-4-helium',
  'gemini-4-hydrogen',
  'gemini-4-hydrogen-tiered'
])

export const antigravityContextWindow: NonNullable<AcpDialect['workingContextWindow']> = (
  launch,
  currentModel
) => {
  const env = resolveProviderChildEnv(launch, process.env)
  const overridden = Boolean(readEnvironmentVariable(env, 'AGY_CLI_AUTO_COMPACT_OVERRIDE')?.trim())
  return (reported) => {
    if (overridden || reported !== MODEL_WINDOW_1M) {
      return reported
    }
    const model = currentModel() ?? ''
    const parsed = parseAntigravityLevelModelId(model)
    const family = parsed?.separator === '-' ? parsed.family : model
    return BUDGET_512K_FAMILIES.has(family) ? DEFAULT_WORKING_BUDGET : reported
  }
}
