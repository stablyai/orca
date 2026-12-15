// The model a card's header names: the agent's own label for it, else its id read as a name.
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { unlistedModelLabel } from '../../../../shared/agent-session/options/model-catalog/model-id-label'
import { launchModelLabel } from '../agent/agent-launch-model-label'

type NamedAgent = { agent?: string | null; model?: string | null }

/** Null when neither is known; an unknown model of a known agent shows the agent's name. */
export function inboxModelLabel({ agent, model }: NamedAgent): string | null {
  if (model) {
    const listed = agent ? launchModelLabel(agent, model) : undefined
    return listed && listed !== model ? listed : unlistedModelLabel(agent ?? '', model)
  }
  return isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : null
}
