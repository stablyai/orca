import { modelPickerSections } from '../../agent-session/options/model-catalog/legacy-agent-models'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'
import { agentMenuRowReady } from './agent-launch-picker-rows'

type Scored = { score: number }

/** The best `limit` of every agent's matches, equal scores listed one agent at a time so a later cut still reaches every agent. */
export function interleaveAgentPickerMatches<T extends Scored>(
  perEntry: readonly (readonly T[])[],
  limit: number
): T[] {
  const best: T[] = []
  const turns = Math.max(0, ...perEntry.map((kept) => kept.length))
  for (let turn = 0; turn < turns; turn += 1) {
    for (const kept of perEntry) {
      if (kept[turn]) {
        best.push(kept[turn])
      }
    }
  }
  return best.sort((a, b) => b.score - a.score).slice(0, limit)
}

/**
 * The best `limit` of every agent's matches, each agent's rows together in entry order. A stronger
 * match always wins; agents take equal scores in turn so one wide catalog can't fill the rows, and
 * an agent the host would still set up takes only the ties ready agents leave.
 */
export function shareAgentPickerMatches<T extends Scored>(
  perEntry: readonly (readonly T[])[],
  limit: number,
  entries: readonly Pick<AgentPickerEntry, 'rows'>[]
): T[] {
  // Why: an entry with no rows (a running session's own agent) isn't one the host lacks.
  const waits = entries.map(({ rows }) => rows.length > 0 && !rows.some(agentMenuRowReady))
  const taken = perEntry.map(() => 0)
  const next = (at: number): number => perEntry[at][taken[at]]?.score ?? -Infinity
  let left = limit
  // Each pass takes the strongest score left, so each agent's rows are a prefix of its list.
  while (left > 0) {
    const top = Math.max(...perEntry.map((_, at) => next(at)))
    if (top === -Infinity) {
      break
    }
    for (const wait of [false, true]) {
      let tied = waits.flatMap((waiting, at) => (waiting === wait && next(at) === top ? [at] : []))
      while (left > 0 && tied.length) {
        for (const at of tied.slice(0, left)) {
          taken[at] += 1
        }
        left -= Math.min(left, tied.length)
        tied = tied.filter((at) => next(at) === top)
      }
    }
  }
  return perEntry.flatMap((kept, at) => kept.slice(0, taken[at])).sort((a, b) => b.score - a.score)
}

/** Places current models before legacy models in search results through modelPickerSections. */
export function orderSearchedAgentPickerSetups<
  T extends { model: Pick<AgentPickerModel, 'id' | 'isLegacy'> }
>(setups: readonly T[], query: string): T[] {
  return modelPickerSections({
    models: setups.map((setup) => ({ id: setup.model.id, isLegacy: setup.model.isLegacy, setup })),
    query
  }).rows.map(({ setup }) => setup)
}

/** Orders one named agent's allocated search slice (current before legacy) via modelPickerSections. */
export function orderNamedAgentPickerSlice(
  entry: AgentPickerEntry,
  models: readonly AgentPickerModel[],
  count: number,
  query: string
) {
  return modelPickerSections({ models: models.slice(0, count), query }).rows.map((model) => ({
    entry,
    model,
    choices: { model: model.id },
    label: model.label
  }))
}

/** Named agent's searchable models capped to `limit`, omitting hidden aliases. */
export function listedSearchedAgentModels(
  models: readonly AgentPickerModel[],
  limit: number
): AgentPickerModel[] {
  const listed: AgentPickerModel[] = []
  for (const model of models) {
    if (listed.length >= limit) {
      break
    }
    if (!model.hidden) {
      listed.push(model)
    }
  }
  return listed
}
