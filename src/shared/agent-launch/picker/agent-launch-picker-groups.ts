import { modelPickerSections } from '../../agent-session/options/model-catalog/legacy-agent-models'
import { optionCatalogAgent } from '../../agent-session/options/option-catalog-agent'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'
import { agentPickerModels } from './agent-launch-picker-catalog'

/** Agents whose models lead the list, in this order; the others keep the host's. */
const LEADING_AGENTS: readonly TuiAgent[] = [
  'claude',
  'codex',
  'antigravity',
  'opencode2',
  'opencode',
  'grok'
]
/** What a group lists before its "More models" row. */
const GROUP_MODELS = 4

type AgentPickerGroupModels = {
  /** Always listed: the default, the next few, and `kept`. */
  top: AgentPickerModel[]
  /** Behind "More models", with older ones last. */
  more: AgentPickerModel[]
}

export const agentPickerModelRowKey = (agent: TuiAgent, model?: string): string =>
  JSON.stringify([agent, model])

/** One agent's models; `kept` stays listed though it is not among the first. */
export function agentPickerGroupModels(
  entry: AgentPickerEntry,
  kept?: string
): AgentPickerGroupModels {
  return splitAgentPickerGroupModels(agentPickerModels(entry), kept)
}

/** The same split for an agent that has models but no launch-profile entry. */
export function splitAgentPickerGroupModels(
  models: readonly AgentPickerModel[],
  kept?: string
): AgentPickerGroupModels {
  const { rows, legacy } = modelPickerSections({ models, current: kept, expanded: true })
  const ordered = [...rows.filter((row) => row.isDefault), ...rows.filter((row) => !row.isDefault)]
  const all = [...ordered, ...(legacy?.rows ?? [])]
  // One model over the limit takes the row its "More models" would.
  const count = all.length <= GROUP_MODELS + 1 ? all.length : Math.min(ordered.length, GROUP_MODELS)
  const rest = all.slice(count)
  const keptRow = rest.find((model) => model.id === kept)
  return {
    top: [...all.slice(0, count), ...(keptRow ? [keptRow] : [])],
    more: rest.filter((model) => model !== keptRow)
  }
}

export function agentPickerListsModels(entry: AgentPickerEntry): boolean {
  return agentPickerModels(entry).some((model) => !model.hidden)
}

/** Leading agents first, then the host's order. */
export function orderAgentPickerGroups(entries: readonly AgentPickerEntry[]): AgentPickerEntry[] {
  const rank = ({ agent }: AgentPickerEntry): number => {
    const at = LEADING_AGENTS.indexOf(agent)
    return at === -1 ? LEADING_AGENTS.length : at
  }
  return entries.toSorted((left, right) => rank(left) - rank(right))
}

/**
 * The agents that get a group of their own while the menu is open: those with known models, and the
 * one in use. Decided once, so a list that loads later never moves another agent's rows.
 */
export function agentPickerGroupedAgents(
  entries: readonly AgentPickerEntry[],
  current: TuiAgent | null
): ReadonlySet<TuiAgent> {
  const listed = new Set(entries.map((entry) => entry.agent))
  // Agent Teams runs Claude's models, which Claude's own group already lists.
  const repeats = ({ agent }: AgentPickerEntry): boolean =>
    optionCatalogAgent(agent) !== agent && listed.has(optionCatalogAgent(agent))
  const known = entries.filter(
    (entry) => entry.agent === current || (agentPickerListsModels(entry) && !repeats(entry))
  )
  if (known.some(agentPickerListsModels)) {
    return new Set(known.map((entry) => entry.agent))
  }
  // Nothing is known yet, as on a first run: the leading agents hold their places while they load.
  const loading = entries.filter(
    (entry) => entry.catalogRead === 'pending' && LEADING_AGENTS.slice(0, 2).includes(entry.agent)
  )
  return new Set([...known, ...loading].map((entry) => entry.agent))
}
