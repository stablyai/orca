import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type {
  AgentSessionInteractionMode,
  AgentSessionInteractionModeChoice
} from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import {
  AGENT_SESSION_INTERACTION_MODE_MAX_LENGTH,
  isAgentSessionInteractionMode
} from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { acpSelectChoices } from './acp-select-choices'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>
/** How a dialect maps and offers its agent's modes. */
export type AcpModeDialect = {
  /** This agent's mode values, mapped to Orca's Build/Plan interaction mode. */
  interactionModes?: Readonly<Record<AgentSessionInteractionMode, string>>
  /** Offer every mode this agent's mode select lists, beside Build and Plan, by its own id. */
  listsAgentModes?: true
}

/** Orca's value for one of the agent's modes: Build and Plan by name, any other by its own id. */
function orcaInteractionMode(dialect: AcpModeDialect, native: string): string | null {
  const modes = dialect.interactionModes
  if (native === modes?.default) {
    return 'default'
  }
  if (native === modes?.plan) {
    return 'plan'
  }
  // An unmapped mode spelled like Orca's own would read back as Build or Plan; one empty or too
  // long to save or send is never offered.
  return dialect.listsAgentModes &&
    !isAgentSessionInteractionMode(native) &&
    native !== '' &&
    native.length <= AGENT_SESSION_INTERACTION_MODE_MAX_LENGTH
    ? native
    : null
}

/** The agent's own mode value for an Orca interaction mode, when its mode select offers it. */
export function acpInteractionModeValue(
  dialect: AcpModeDialect,
  modeOption: SelectOption | null,
  value: string
): string | null {
  if (!dialect.interactionModes || !modeOption) {
    return null
  }
  const native = isAgentSessionInteractionMode(value) ? dialect.interactionModes[value] : value
  return acpSelectChoices(modeOption).some(
    (choice) => choice.value === native && orcaInteractionMode(dialect, native) !== null
  )
    ? native
    : null
}

/** Every mode the agent's mode select lists, with the one it runs; null unless the dialect offers
 *  them and at least one is usable. */
export function acpInteractionModes(
  dialect: AcpModeDialect,
  modeOption: SelectOption | null
): { choices: AgentSessionInteractionModeChoice[]; current: string | undefined } | null {
  if (!dialect.interactionModes || !dialect.listsAgentModes || !modeOption) {
    return null
  }
  const choices: AgentSessionInteractionModeChoice[] = []
  for (const choice of acpSelectChoices(modeOption)) {
    const value = orcaInteractionMode(dialect, choice.value)
    if (value !== null && !choices.some((listed) => listed.value === value)) {
      choices.push({
        value,
        label: choice.name || choice.value,
        ...(choice.description ? { description: choice.description } : {})
      })
    }
  }
  if (choices.length === 0) {
    return null
  }
  const current = orcaInteractionMode(dialect, modeOption.currentValue) ?? undefined
  return {
    choices,
    current: current !== undefined && choices.some((c) => c.value === current) ? current : undefined
  }
}
