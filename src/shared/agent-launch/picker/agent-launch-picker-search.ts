import { agentPickerModels } from './agent-launch-picker-catalog'
import { resolveAgentChoiceLayers } from '../choices/agent-choice-layers'
import {
  interleaveAgentPickerMatches,
  listedSearchedAgentModels,
  orderNamedAgentPickerSlice,
  orderSearchedAgentPickerSetups,
  shareAgentPickerMatches
} from './agent-launch-picker-search-share'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'
import type { AgentDedicatedChoices } from '../choices/agent-launch-choices'
import { isUltracodeEffort } from '../../native-chat/input/session-options/native-chat-effort-levels'
import {
  searchedEffortText,
  searchedLevels,
  searchedUltracode,
  type SearchedUltracode
} from './agent-launch-picker-search-ultracode'

export type AgentPickerSetup = {
  entry: AgentPickerEntry
  model: AgentPickerModel
  choices: AgentDedicatedChoices
  label: string
  /** The effort the query named, with its English label; Ultracode is not among `model.efforts`. */
  effort?: AgentPickerModel['efforts'][number]
  /** Set when the choices only work in a chat (Ultracode), whatever the entry opens by default. */
  surface?: 'chat'
}

/** The parts of a result its named effort decides. */
export const searchedEffortSetup = (
  effort: AgentPickerModel['efforts'][number] | undefined
): Pick<AgentPickerSetup, 'effort' | 'surface'> =>
  effort ? { effort, ...(isUltracodeEffort(effort.value) ? { surface: 'chat' } : {}) } : {}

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
    const starts = tokens(haystack)
    // One or two letters only start a word, so "pi" names Pi and not Copilot.
    return words.every((word) =>
      /^[a-z]{1,2}$/.test(word)
        ? starts.some((start) => start.startsWith(word))
        : haystack.includes(word)
    )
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
type ModelTokens = { words: string[]; versions: string[] }
const normalizedModels = new WeakMap<AgentPickerModel, ModelTokens>()
const modelTokens = (model: AgentPickerModel): ModelTokens => {
  let normalized = normalizedModels.get(model)
  if (!normalized) {
    const words = tokens([model.id, model.label].join(' '))
    normalized = { words, versions: versionTokens(words) }
    normalizedModels.set(model, normalized)
  }
  return normalized
}

const EXTRA_HIGH_RE = /extra[\s-]*high/g
const XHIGH_HIGHLIGHT_LENGTH = 'extra high'.length
const CHAR_0 = 48
const CHAR_9 = 57
const CHAR_A = 97
const CHAR_Z = 122

const tokens = (value: string): string[] =>
  value
    .toLowerCase()
    .replace(EXTRA_HIGH_RE, 'xhigh')
    .split(/[\s_\-/·]+/)
    .filter(Boolean)

// Versions glued to a letter, such as the 3.2 in `k3.2`.
const versionTokens = (words: readonly string[]): string[] => {
  const versions = new Set<string>()
  for (const word of words) {
    for (let i = 1; i < word.length; i += 1) {
      const prev = word.charCodeAt(i - 1)
      const curr = word.charCodeAt(i)
      if (prev >= CHAR_A && prev <= CHAR_Z && curr >= CHAR_0 && curr <= CHAR_9) {
        versions.add(word.slice(i))
      }
    }
  }
  return [...versions]
}

const score = (word: string, values: readonly string[]): number =>
  values.includes(word)
    ? 2
    : word.length >= 2 && values.some((value) => value.startsWith(word))
      ? 1
      : 0

// Below 1, the weakest score of a whole-token match.
const modelScore = (word: string, { words, versions }: ModelTokens): number =>
  score(word, words) || score(word, versions) / 4

const patternWeight = (word: string): number =>
  word === 'xhigh' ? XHIGH_HIGHLIGHT_LENGTH : word.length

/** Finds the words search scores in a label, so highlights agree with what matched. */
export function agentPickerSearchPattern(query: string): RegExp | null {
  const words = [...new Set(tokens(query))]
    .sort((a, b) => patternWeight(b) - patternWeight(a))
    .map((word) =>
      word === 'xhigh'
        ? `(?:xhigh|${EXTRA_HIGH_RE.source})`
        : word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    )
  return words.length ? new RegExp(words.join('|'), 'gi') : null
}

type RankedSetup = { setup: AgentPickerSetup; score: number }
type Effort = AgentPickerModel['efforts'][number]
type Match = { entry: AgentPickerEntry; model: AgentPickerModel; effort?: Effort; score: number }

const normalizedEfforts = new WeakMap<Effort, string[]>()
const effortTokens = (effort: Effort): string[] => {
  let words = normalizedEfforts.get(effort)
  if (!words) {
    words = tokens(searchedEffortText(effort))
    normalizedEfforts.set(effort, words)
  }
  return words
}

// Why per entry: each catalog's exact words and level words are gathered once, not per keystroke.
type EntryIndex = {
  exact: Map<string, number[]>
  effortWords: string[]
  ultracode: Map<string, SearchedUltracode>
}
const entryIndexes = new WeakMap<AgentPickerEntry, EntryIndex>()
const entryIndex = (entry: AgentPickerEntry): EntryIndex => {
  let index = entryIndexes.get(entry)
  if (!index) {
    const exact = new Map<string, number[]>()
    const effortWords = new Set<string>()
    pickerModels(entry).forEach((model, at) => {
      for (const word of new Set(modelTokens(model).words)) {
        const models = exact.get(word)
        if (models) {
          models.push(at)
        } else {
          exact.set(word, [at])
        }
      }
      for (const effort of searchedLevels(model)) {
        effortTokens(effort).forEach((word) => effortWords.add(word))
      }
    })
    const ultracode = searchedUltracode(
      entry,
      entry.defaultSurface === 'chat' ? pickerModels(entry) : undefined
    )
    for (const { alone } of ultracode.values()) {
      effortTokens(alone).forEach((word) => effortWords.add(word))
    }
    index = { exact, effortWords: [...effortWords], ultracode }
    entryIndexes.set(entry, index)
  }
  return index
}

const fullAt = (best: Match[], limit: number, total: number): boolean =>
  best.length >= limit && total <= (best.at(-1)?.score ?? -1)

// Kept in score order; an equal score stays after earlier ones, as a stable sort would.
function keepBest(best: Match[], match: Match, limit: number): void {
  const at = best.findIndex((kept) => kept.score < match.score)
  if (at !== -1) {
    best.splice(at, 0, match)
    best.length = Math.min(best.length, limit)
  } else if (best.length < limit) {
    best.push(match)
  }
}

function rankEntryMatches(
  entry: AgentPickerEntry,
  words: readonly string[],
  best: Match[],
  limit: number
): void {
  if (!entry.surfaces.length) {
    return
  }
  const agentWords = tokens([entry.agent, entry.label, ...agentPickerEntryAliases(entry)].join(' '))
  // Why: a model counts only where it matches a word better than the agent's name does, so
  // `code` finds Codex's `code-special` without a query naming Codex admitting its whole catalog.
  const agentScores = words.map((word) => score(word, agentWords))
  if (agentScores.every((value) => value === 2)) {
    return
  }
  const index = entryIndex(entry)
  const models = pickerModels(entry)
  // Every word names the agent, so only an exact model word can beat it: look those up, in catalog order.
  const candidates = agentScores.every((value) => value > 0)
    ? [
        ...new Set(
          words.flatMap((word, i) => (agentScores[i] === 1 ? (index.exact.get(word) ?? []) : []))
        )
      ]
        .sort((a, b) => a - b)
        .map((at) => models[at])
    : models
  // A level can only add a word some level of this agent matches; read once, and only if a model matches.
  let effortScores: number[] | undefined
  for (const model of candidates) {
    const modelWords = modelTokens(model)
    const shown = words.map((word, i) => Math.max(agentScores[i], modelScore(word, modelWords)))
    if (!shown.some((value, i) => value > agentScores[i])) {
      continue
    }
    effortScores ??= words.map((word) => score(word, index.effortWords))
    const scores = effortScores
    const names = (effort: Effort): boolean =>
      words.some((word, i) => score(word, effortTokens(effort)) > shown[i])
    let effortQuery: Effort[] = []
    if (shown.some((value, i) => scores[i] > value)) {
      const levels = searchedLevels(model).filter(names)
      const ultracode = index.ultracode.get(model.id)
      const withUltracode = ultracode && names(ultracode.alone) ? ultracode : undefined
      const atLevels = withUltracode ? levels.flatMap((level) => withUltracode.at(level) ?? []) : []
      effortQuery = atLevels.length ? atLevels : withUltracode ? [withUltracode.alone] : levels
    }
    const efforts = effortQuery.length ? effortQuery : [undefined]
    for (const effort of efforts) {
      const values = effort
        ? words.map((word, i) => Math.max(shown[i], score(word, effortTokens(effort))))
        : shown
      if (values.includes(0)) {
        continue
      }
      // A glued version ranks its match below every match without one, whatever the other words score.
      const penalty = values.some((value) => value < 1) ? 2 * words.length : 0
      const total = values.reduce((a, b) => a + b, 0) - penalty
      // Full, a match no stronger than the last kept one can't displace it: one comparison, no record.
      if (!fullAt(best, limit, total)) {
        keepBest(best, { entry, model, effort, score: total }, limit)
      }
    }
  }
}

// Why bounded: only the best `limit` matches are kept while scanning, so a wide catalog builds no extra rows.
// With no `combine`, one list fills in entry order, so earlier agents keep equal scores; `combine`
// ranks each agent apart so one agent's equal scores can't fill the rows.
function rankAgentPickerSetups(
  entries: readonly AgentPickerEntry[],
  words: readonly string[],
  limit: number,
  combine?: (
    perEntry: readonly (readonly Match[])[],
    limit: number,
    entries: readonly AgentPickerEntry[]
  ) => Match[]
): RankedSetup[] {
  let best: Match[] = []
  if (combine) {
    const perEntry = entries.map((entry) => {
      const kept: Match[] = []
      rankEntryMatches(entry, words, kept, limit)
      return kept
    })
    best = combine(perEntry, limit, entries)
  } else {
    for (const entry of entries) {
      rankEntryMatches(entry, words, best, limit)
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
      label: [entry.label, model.label, effort?.label].filter(Boolean).join(' · '),
      ...searchedEffortSetup(effort)
    },
    score: total
  }))
}

// Glued-version matches score below zero.
const isDirect = ({ score: total }: RankedSetup): boolean => total > 0

/** Current models before legacy ones, with every glued-version match after the direct ones. */
function orderRankedSetups(ranked: readonly RankedSetup[], query: string): AgentPickerSetup[] {
  const ordered = (matches: readonly RankedSetup[]) =>
    orderSearchedAgentPickerSetups(
      matches.map(({ setup }) => setup),
      query
    )
  return [
    ...ordered(ranked.filter(isDirect)),
    ...ordered(ranked.filter((match) => !isDirect(match)))
  ]
}

/** `directOnly` leaves out glued-version matches, for lists where a weak match would take Enter. */
export function searchAgentPickerSetups(
  entries: readonly AgentPickerEntry[],
  query: string,
  { limit = 8, directOnly = false }: { limit?: number; directOnly?: boolean } = {}
): AgentPickerSetup[] {
  const words = tokens(query)
  if (!words.length) {
    return []
  }
  // Why sequential: the launch menu lists agents default first, so their order decides equal scores.
  const ranked = rankAgentPickerSetups(entries, words, limit)
  return orderRankedSetups(directOnly ? ranked.filter(isDirect) : ranked, query)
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
    .map((entry) => ({
      entry,
      models: listedSearchedAgentModels(pickerModels(entry), limit)
    }))
  const key = (agent: string, model: string) => `${agent}\u0000${model}`
  const namedAgents = new Set(lists.map(({ entry }) => entry.agent))
  // Other agents' matches, and named agents' matches their lists may not reach, ranked apart so one
  // wide named catalog can't fill the pool before another agent's match.
  const others = rankAgentPickerSetups(
    entries.filter((entry) => !namedAgents.has(entry.agent)),
    words,
    Math.min(MATCH_ROWS, limit),
    shareAgentPickerMatches
  )
  const namedMatches = rankAgentPickerSetups(
    entries.filter((entry) => namedAgents.has(entry.agent)),
    words,
    limit,
    interleaveAgentPickerMatches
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
      orderNamedAgentPickerSlice(entry, models, taken[i], query)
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
  // Glued-version matches only fill rows left over by the named agents.
  const reserve = Math.min(
    MATCH_ROWS,
    unlisted(allocate(limit - Math.min(MATCH_ROWS, others.filter(isDirect).length))).filter(
      isDirect
    ).length
  )
  const named = allocate(limit - reserve)
  const rest = unlisted(named).slice(0, limit - named.length)
  return [...named, ...orderRankedSetups(rest, query)]
}
