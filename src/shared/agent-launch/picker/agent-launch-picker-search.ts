import { agentPickerModels } from './agent-launch-picker-catalog'
import { resolveAgentChoiceLayers } from '../choices/agent-choice-layers'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'
import type { AgentDedicatedChoices } from '../choices/agent-launch-choices'

export type AgentPickerSetup = {
  entry: AgentPickerEntry
  model: AgentPickerModel
  choices: AgentDedicatedChoices
  label: string
}

const AGENT_SEARCH_ALIASES: Partial<Record<TuiAgent, readonly string[]>> = {
  antigravity: ['agy']
}

function agentPickerEntryAliases(
  entry: Pick<AgentPickerEntry, 'agent' | 'aliases'>
): readonly string[] {
  const builtIn = AGENT_SEARCH_ALIASES[entry.agent] ?? []
  return entry.aliases?.length ? [...builtIn, ...entry.aliases] : builtIn
}

export function filterAgentPickerEntries(
  entries: readonly AgentPickerEntry[],
  query: string
): AgentPickerEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) {
    return [...entries]
  }
  return entries.filter((entry) => {
    const haystack = [entry.agent, entry.label, ...agentPickerEntryAliases(entry)]
      .join(' ')
      .toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

// Why: entries are kept between keystrokes, so each catalog is projected once rather than per keystroke.
const projectedModels = new WeakMap<AgentPickerEntry, AgentPickerModel[]>()
const pickerModels = (entry: AgentPickerEntry): AgentPickerModel[] => {
  let models = projectedModels.get(entry)
  if (!models) {
    models = agentPickerModels(entry)
    projectedModels.set(entry, models)
  }
  return models
}

// Why: projected models are kept per entry, so each model is normalized once rather than per keystroke.
const normalizedModels = new WeakMap<AgentPickerModel, string[]>()
const modelTokens = (model: AgentPickerModel): string[] => {
  let words = normalizedModels.get(model)
  if (!words) {
    words = tokens([model.id, model.label].join(' '))
    normalizedModels.set(model, words)
  }
  return words
}

const tokens = (value: string): string[] =>
  value
    .toLowerCase()
    .replace(/extra[\s-]*high/g, 'xhigh')
    .split(/[\s_\-/·]+/)
    .filter(Boolean)
const score = (word: string, values: readonly string[]): number =>
  values.includes(word)
    ? 2
    : word.length >= 2 && values.some((value) => value.startsWith(word))
      ? 1
      : 0

/** Finds the words search scores in a label, so highlights agree with what matched. */
export function agentPickerSearchPattern(query: string): RegExp | null {
  const words = tokens(query)
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return words.length ? new RegExp(words.join('|'), 'gi') : null
}

type RankedSetup = { setup: AgentPickerSetup; score: number }

// Why bounded: only the best `limit` matches are kept while scanning, so a wide catalog builds no extra rows.
function rankAgentPickerSetups(
  entries: readonly AgentPickerEntry[],
  words: readonly string[],
  limit: number
): RankedSetup[] {
  const best: {
    entry: AgentPickerEntry
    model: AgentPickerModel
    effort?: AgentPickerModel['efforts'][number]
    score: number
  }[] = []
  for (const entry of entries) {
    if (!entry.surfaces.length) {
      continue
    }
    const agentWords = tokens(
      [entry.agent, entry.label, ...agentPickerEntryAliases(entry)].join(' ')
    )
    // Why: a model counts only where it matches a word better than the agent's name does, so
    // `code` finds Codex's `code-special` without a query naming Codex admitting its whole catalog.
    const agentScores = words.map((word) => score(word, agentWords))
    if (agentScores.every((value) => value === 2)) {
      continue
    }
    for (const model of pickerModels(entry)) {
      const modelWords = modelTokens(model)
      if (!words.some((word, i) => score(word, modelWords) > agentScores[i])) {
        continue
      }
      const effortQuery = model.efforts.filter((effort) =>
        words.some(
          (word, i) =>
            score(word, tokens(`${effort.value} ${effort.label}`)) >
            Math.max(agentScores[i], score(word, modelWords))
        )
      )
      const efforts = effortQuery.length ? effortQuery : [undefined]
      for (const effort of efforts) {
        const effortWords = effort ? tokens(`${effort.value} ${effort.label}`) : []
        const values = words.map((word) =>
          score(word, [...agentWords, ...modelWords, ...effortWords])
        )
        if (values.some((value) => value === 0)) {
          continue
        }
        const total = values.reduce((a, b) => a + b, 0)
        // Full, a match no stronger than the last kept one can't displace it: one comparison, not a scan.
        if (best.length >= limit && total <= (best.at(-1)?.score ?? -1)) {
          continue
        }
        // Kept in score order; an equal score stays after earlier ones, as a stable sort would.
        const at = best.findIndex((match) => match.score < total)
        if (at !== -1) {
          best.splice(at, 0, { entry, model, effort, score: total })
          best.length = Math.min(best.length, limit)
        } else if (best.length < limit) {
          best.push({ entry, model, effort, score: total })
        }
      }
    }
  }
  return best.map(({ entry, model, effort, score: total }) => ({
    setup: {
      entry,
      model,
      choices: resolveAgentChoiceLayers({
        agent: entry.agent,
        explicit: { model: model.id, ...(effort ? { options: { effort: effort.value } } : {}) },
        argumentOwner: 'defaults'
      }),
      label: [entry.label, model.label, effort?.label].filter(Boolean).join(' · ')
    },
    score: total
  }))
}

export function searchAgentPickerSetups(
  entries: readonly AgentPickerEntry[],
  query: string,
  limit = 8
): AgentPickerSetup[] {
  const words = tokens(query)
  return words.length ? rankAgentPickerSetups(entries, words, limit).map(({ setup }) => setup) : []
}

/** The most rows one search shows: past a few screens, a longer query finds a model faster than scrolling. */
export const AGENT_PICKER_SEARCH_LIMIT = 60
/** Rows kept for model matches beside a named agent's own list. */
const MATCH_ROWS = 24

/**
 * Launchable agents' models a query names, at most `limit`: each named agent's own list (shared
 * evenly, one each in turn), then model and level matches, strongest first.
 */
export function searchAgentPickerModels(
  entries: readonly AgentPickerEntry[],
  query: string,
  limit = AGENT_PICKER_SEARCH_LIMIT
): AgentPickerSetup[] {
  const words = tokens(query)
  if (!words.length) {
    return []
  }
  const lists = filterAgentPickerEntries(entries, query)
    .filter((entry) => entry.surfaces.length)
    .map((entry) => {
      const models: AgentPickerModel[] = []
      for (const model of pickerModels(entry)) {
        if (models.length >= limit) {
          break
        }
        if (!model.hidden) {
          models.push(model)
        }
      }
      return { entry, models }
    })
  const key = (agent: string, model: string) => `${agent}\u0000${model}`
  const namedAgents = new Set(lists.map(({ entry }) => entry.agent))
  // Other agents' matches, and named agents' matches their lists may not reach, ranked apart so one
  // wide named catalog can't fill the pool before another agent's match.
  const others = rankAgentPickerSetups(
    entries.filter((entry) => !namedAgents.has(entry.agent)),
    words,
    Math.min(MATCH_ROWS, limit)
  )
  const namedMatches = rankAgentPickerSetups(
    entries.filter((entry) => namedAgents.has(entry.agent)),
    words,
    limit
  )
  const plain = ({ setup }: RankedSetup) => setup.choices.options?.effort === undefined
  // Named agents take rows in turn up to `rows`; each shows the first `taken` of its list.
  const allocate = (rows: number): AgentPickerSetup[] => {
    const taken = lists.map(() => 0)
    let total = 0
    while (total < rows && lists.some((list, i) => taken[i] < list.models.length)) {
      lists.forEach((list, i) => {
        if (total < rows && taken[i] < list.models.length) {
          taken[i] += 1
          total += 1
        }
      })
    }
    return lists.flatMap(({ entry, models }, i) =>
      models
        .slice(0, taken[i])
        .map((model) => ({ entry, model, choices: { model: model.id }, label: model.label }))
    )
  }
  // A plain match the shown rows already list would repeat it. The rest rank by strength across
  // agents (an exact word before a prefix), so the strongest matches make the cut.
  const unlisted = (shown: AgentPickerSetup[]): RankedSetup[] => {
    const listed = new Set(shown.map(({ entry, model }) => key(entry.agent, model.id)))
    return [...others, ...namedMatches]
      .filter(
        (match) => !plain(match) || !listed.has(key(match.setup.entry.agent, match.setup.model.id))
      )
      .sort((a, b) => b.score - a.score)
  }
  const reserve = Math.min(
    MATCH_ROWS,
    unlisted(allocate(limit - Math.min(MATCH_ROWS, others.length))).length
  )
  const named = allocate(limit - reserve)
  return [
    ...named,
    ...unlisted(named)
      .slice(0, limit - named.length)
      .map(({ setup }) => setup)
  ]
}
