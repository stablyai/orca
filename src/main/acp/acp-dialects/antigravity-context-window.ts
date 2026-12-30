import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { parseAntigravityLevelModelId } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import type { AcpDialect } from './acp-dialect'

const MODEL_WINDOW_1M = 1_048_576
// agy sends the 1M model window over ACP but compacts these models within lower defaults (agy 1.6.6).
const GEMINI_4_WORKING_BUDGET = 512_000
const CLAUDE_1M_WORKING_BUDGET = 840_000

const DEFAULT_WORKING_BUDGET_BY_FAMILY = new Map<string, number>([
  ['gemini-4-neon', GEMINI_4_WORKING_BUDGET],
  ['gemini-4-carbon', GEMINI_4_WORKING_BUDGET],
  ['gemini-helium', GEMINI_4_WORKING_BUDGET],
  ['gemini-4-helium', GEMINI_4_WORKING_BUDGET],
  ['gemini-4-hydrogen', GEMINI_4_WORKING_BUDGET],
  ['gemini-4-hydrogen-tiered', GEMINI_4_WORKING_BUDGET],
  ['gemini-pro-orchestrator-neon', GEMINI_4_WORKING_BUDGET],
  ['gemini-pro-orchestrator', GEMINI_4_WORKING_BUDGET],
  ['claude-opus-5-5', CLAUDE_1M_WORKING_BUDGET],
  ['claude-sonnet-5-5', CLAUDE_1M_WORKING_BUDGET]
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
    return DEFAULT_WORKING_BUDGET_BY_FAMILY.get(family) ?? reported
  }
}
