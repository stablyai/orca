import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

function buildCodeBuddyEffort(agent: 'codebuddy' | 'codebuddy-cn'): CatalogOption {
  return {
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
        agent,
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
  }
}

function buildCodeBuddySessionOptionCatalog(
  agent: 'codebuddy' | 'codebuddy-cn'
): AgentSessionOptionCatalog {
  const effort = buildCodeBuddyEffort(agent)
  return {
    supportsWorkerLaunchPreferences: true,
    // Stable CLI aliases let CodeBuddy resolve the account's current model choices.
    models: [
      { id: 'default-model', label: 'Default' },
      { id: 'fast-model', label: 'Fast' },
      { id: 'balanced-model', label: 'Balanced' },
      { id: 'primary-model', label: 'Primary' },
      { id: 'deep-model', label: 'Deep' }
    ].map((model) => ({ ...model, options: [effort] })),
    modelApply: {
      ...agentChoiceCliApply(
        agent,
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
    unknownModelOptions: [effort]
  }
}

export const CODEBUDDY_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog =
  buildCodeBuddySessionOptionCatalog('codebuddy')

export const CODEBUDDY_CN_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog =
  buildCodeBuddySessionOptionCatalog('codebuddy-cn')
