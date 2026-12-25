import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

const CODEBUDDY_EFFORT = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'minimal', label: 'Minimal' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' },
      { value: 'max', label: 'Max' }
    ],
    defaultValue: 'medium'
  },
  apply: {
    ...agentChoiceCliApply(
      'codebuddy',
      [
        {
          kind: 'value',
          names: ['--effort'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--effort'
    )
  }
} satisfies CatalogOption

export function codeBuddyLegacyModels() {
  return [
    { id: 'default-model', label: 'Default' },
    { id: 'fast-model', label: 'Fast' },
    { id: 'balanced-model', label: 'Balanced' },
    { id: 'primary-model', label: 'Primary' },
    { id: 'deep-model', label: 'Deep' }
  ].map((model) => ({
    ...model,
    isDefault: false,
    efforts: CODEBUDDY_EFFORT.kind.choices,
    defaultEffort: CODEBUDDY_EFFORT.kind.defaultValue
  }))
}

export const CODEBUDDY_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'codebuddy',
      [
        {
          kind: 'value',
          names: ['--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    )
  },
  unknownModelOptions: [CODEBUDDY_EFFORT]
}
