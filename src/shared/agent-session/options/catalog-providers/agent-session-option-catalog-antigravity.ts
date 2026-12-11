import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'
import { ANTIGRAVITY_EFFORT_LEVELS, composeAntigravityLaunchModel } from './antigravity-level-model'

export {
  ANTIGRAVITY_EFFORT_LEVELS,
  ANTIGRAVITY_LEVEL_SUFFIX,
  composeAntigravityLaunchModel,
  isAntigravityLeveledModel,
  parseAntigravityLevelModelId,
  type AntigravityEffortLevel
} from './antigravity-level-model'

/** agy parses Go flags, where single- and double-dash spellings are the same flag. */
export const ANTIGRAVITY_MODEL_FLAGS = ['--model', '-model'] as const
export const ANTIGRAVITY_EFFORT_FLAGS = ['--effort', '-effort'] as const

const ANTIGRAVITY_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ],
    defaultValue: 'high'
  },
  apply: {
    ...agentChoiceCliApply(
      'antigravity',
      [
        {
          kind: 'value',
          names: ANTIGRAVITY_EFFORT_FLAGS,
          lift: 'separate-and-long-equals'
        }
      ],
      '--effort'
    ),
    midSession: { kind: 'command', build: (value) => `/effort ${String(value)}` }
  }
}

export const ANTIGRAVITY_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Model availability is account-scoped; worker-start accepts the slug reported by `agy models`.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'antigravity',
      [
        {
          kind: 'value',
          names: ANTIGRAVITY_MODEL_FLAGS,
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    ),
    midSession: { kind: 'agent-picker', command: '/model' }
  },
  unknownModelOptions: [ANTIGRAVITY_EFFORT],
  composeModelValue: (modelId, values) => composeAntigravityLaunchModel(modelId, values.effort)
}

/** The level agy runs after a model switch (probed on agy 1.5.28): the current one where the new
 *  model offers it, else the nearest lower offered level, else the lowest offered. None for a level
 *  spelled another way. */
export function antigravityCarriedLevel(
  level: string,
  offered: readonly string[]
): string | undefined {
  const order: readonly string[] = ANTIGRAVITY_EFFORT_LEVELS
  if (!order.includes(level)) {
    return undefined
  }
  const ranked = order.filter((entry) => offered.includes(entry))
  const below = ranked.filter((entry) => order.indexOf(entry) <= order.indexOf(level))
  return below.at(-1) ?? ranked[0]
}
