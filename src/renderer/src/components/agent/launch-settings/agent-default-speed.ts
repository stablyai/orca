import { agentPickerEntryOptions } from '../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { getAgentSessionOptionLaunchCatalog } from '../../../../../shared/agent-session/options/agent-session-option-catalog'
import type { CatalogOption } from '../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentChoicePatch,
  AgentModelOptionChoices
} from '../../../../../shared/agent-launch/choices/agent-launch-choices'

type AgentDefaultSpeedInput = {
  agent: TuiAgent
  /** The host's models; without them the release's own list answers. */
  listing: AgentSessionModelCatalogResult | undefined
  saved: AgentModelOptionChoices | undefined
}

/** Claude's Fast mode or Codex's Speed. Cursor's Fast is part of its model id, so it has none here. */
function speedOf(agent: TuiAgent): CatalogOption | undefined {
  return getAgentSessionOptionLaunchCatalog(agent)?.unknownModelOptions?.find(
    ({ id, apply }) => (id === 'fastMode' || id === 'serviceTier') && apply.launchArgs
  )
}

/** The launch picker's rule for one model. With none chosen, nothing says which model will run. */
function offeredSpeed(
  { agent, listing }: AgentDefaultSpeedInput,
  model: string | null | undefined
): CatalogOption | undefined {
  const speed = speedOf(agent)
  return speed && model
    ? agentPickerEntryOptions(
        { agent, catalog: listing ?? { origin: 'unknown' }, terminal: {} },
        model,
        'terminal'
      ).find(({ id }) => id === speed.id)
    : undefined
}

/** The speed row for the saved model. A saved speed keeps its row, so it can always be turned off. */
export function agentDefaultSpeedOption(input: AgentDefaultSpeedInput): CatalogOption | undefined {
  const speed = speedOf(input.agent)
  return (
    offeredSpeed(input, input.saved?.model) ??
    (speed && input.saved?.options?.[speed.id] !== undefined ? speed : undefined)
  )
}

/** A model pick clears a saved speed the new model lacks: Fast costs more, so it never carries over. */
export function withoutUnofferedSpeed(
  input: AgentDefaultSpeedInput,
  patch: AgentChoicePatch
): AgentChoicePatch {
  const speed = speedOf(input.agent)
  return speed &&
    patch.model !== undefined &&
    patch.model !== (input.saved?.model ?? null) &&
    input.saved?.options?.[speed.id] !== undefined &&
    !offeredSpeed(input, patch.model)
    ? { ...patch, options: { ...patch.options, [speed.id]: null } }
    : patch
}
