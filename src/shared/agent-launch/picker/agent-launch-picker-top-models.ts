import { modelPickerSections } from '../../agent-session/options/model-catalog/legacy-agent-models'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'
import { agentPickerModels } from './agent-launch-picker-catalog'

/** The agents that lead the list, in order, and how many of each one's models do. */
const LEADING_MODELS: readonly (readonly [TuiAgent, number])[] = [
  ['claude', 3],
  ['codex', 2],
  ['antigravity', 2],
  ['opencode', 3],
  ['grok', 1]
]
/** One agent's further models; search finds the rest, so a wide catalog can't flood the list. */
const MORE_MODELS = 10

/** A model, or an agent whose models are not listed, which starts with its own default. */
export type AgentPickerModelRow = {
  key: string
  entry: AgentPickerEntry
  model?: AgentPickerModel
}

export const agentPickerModelRowKey = (agent: TuiAgent, model?: string): string =>
  `${agent}\u0000${model ?? ''}`

const modelRow = (entry: AgentPickerEntry, model?: AgentPickerModel): AgentPickerModelRow => ({
  key: agentPickerModelRowKey(entry.agent, model?.id),
  entry,
  model
})

/** Every agent's models as one list: the leading agents' top few, one per other agent, then more. */
export function agentPickerModelRows(
  entries: readonly AgentPickerEntry[],
  /** A row that keeps its place among its agent's first ones though it is not a top model. */
  pinnedKey?: string
): { leading: AgentPickerModelRow[]; others: AgentPickerModelRow[]; more: AgentPickerModelRow[] } {
  const more: AgentPickerModelRow[] = []
  const firstRows = (entry: AgentPickerEntry, count: number): AgentPickerModelRow[] => {
    const all = agentPickerModels(entry)
    const { rows } = modelPickerSections({ models: all })
    const ordered = [
      ...rows.filter((row) => row.isDefault),
      ...rows.filter((row) => !row.isDefault)
    ]
    const isPinned = ({ id }: { id: string }): boolean =>
      agentPickerModelRowKey(entry.agent, id) === pinnedKey
    const first = ordered.slice(0, count)
    const pinned = first.some(isPinned) ? undefined : all.find(isPinned)
    const rest = ordered.slice(count).filter((model) => !isPinned(model))
    more.push(...rest.slice(0, MORE_MODELS).map((model) => modelRow(entry, model)))
    const unlisted = agentPickerModelRowKey(entry.agent) === pinnedKey
    return [
      ...(unlisted || !first.length ? [modelRow(entry)] : []),
      ...[...first, ...(pinned ? [pinned] : [])].map((model) => modelRow(entry, model))
    ]
  }
  const leads = new Set(LEADING_MODELS.map(([agent]) => agent))
  const leading = LEADING_MODELS.flatMap(([agent, count]) =>
    entries.filter((entry) => entry.agent === agent).flatMap((entry) => firstRows(entry, count))
  )
  const others = entries
    .filter((entry) => !leads.has(entry.agent))
    .flatMap((entry) => firstRows(entry, 1))
  return { leading, others, more }
}
