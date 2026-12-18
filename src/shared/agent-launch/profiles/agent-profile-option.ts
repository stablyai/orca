import { agentChoiceCliApply } from '../choices/agent-choice-cli-apply'
import type { CatalogOption } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  AGENT_PROFILE_OPTION_ID,
  agentProfileFlagNames,
  isAgentProfileName,
  type AgentProfileAgent
} from './agent-profiles'

/** The launch choice that names a named config profile (`--profile <name>`). */
export function agentProfileCatalogOption(agent: AgentProfileAgent): CatalogOption {
  const apply = agentChoiceCliApply(
    agent,
    [
      {
        kind: 'value',
        names: agentProfileFlagNames(agent),
        lift: 'separate-and-long-equals'
      }
    ],
    '--profile'
  )
  return {
    id: AGENT_PROFILE_OPTION_ID,
    label: 'Profile',
    category: 'model_config',
    kind: { type: 'select', choices: [], defaultValue: '' },
    apply: {
      ...apply,
      launchArgs: (value, trailing) => {
        const profile = typeof value === 'string' ? value : ''
        return isAgentProfileName(agent, profile)
          ? (apply.launchArgs?.(profile, trailing) ?? [])
          : []
      }
    }
  }
}
