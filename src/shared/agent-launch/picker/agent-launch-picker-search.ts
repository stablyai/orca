import {
  PICKER_FUZZY_MAX_QUERY_LENGTH,
  PICKER_MATCH_ROWS,
  agentPickerEntryAliases,
  agentPickerEntryWords,
  agentPickerIsLiteralTerm,
  agentPickerRawQueryTerms,
  agentPickerSearchTokens as tokens,
  pickerLiteralBonus,
  pickerModelWordAlias,
  resolveQueryAgents
} from './agent-launch-picker-match'
import {
  entryIndex,
  effortTokens,
  modelIdLower,
  modelTokens,
  pickerModels,
  type ModelTokens,
  type PickerEffort
} from './agent-launch-picker-model-words'
import { searchAgentPickerModelsFuzzy } from './agent-launch-picker-fuzzy-search'
import { orderedPriorityAgents } from './agent-launch-picker-priority'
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

export type AgentPickerSetup = {
  entry: AgentPickerEntry
  model: AgentPickerModel
  choices: AgentDedicatedChoices
  label: string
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

const EXTRA_HIGH_RE = /extra[\s-]*high/g
const XHIGH_HIGHLIGHT_LENGTH = 'extra high'.length

const score = (word: string, values: readonly string[]): number =>
  values.includes(word)
    ? 2
    : word.length >= 2 && values.some((value) => value.startsWith(word))
      ? 1
      : 0

// Versions glued to a letter score below 1, the weakest score of a whole-token match.
const modelWordScore = (word: string, { words, versions }: ModelTokens): number => {
  const direct = score(word, words)
  if (direct) {
    return direct
  }
  const alias = pickerModelWordAlias(word)
  if (alias && words.includes(alias)) {
    return 2
  }
  return score(word, versions) / 4
}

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
type Match = {
  entry: AgentPickerEntry
  model: AgentPickerModel
  effort?: PickerEffort
  score: number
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
  limit: number,
  literalTerms?: readonly string[]
): void {
  if (!entry.surfaces.length) {
    return
  }
  const agentWords = agentPickerEntryWords(entry)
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
          words.flatMap((word, i) => {
            if (agentScores[i] !== 1) {
              return []
            }
            const alias = pickerModelWordAlias(word)
            return [
              ...(index.exact.get(word) ?? []),
              ...(alias ? (index.exact.get(alias) ?? []) : [])
            ]
          })
        )
      ]
        .sort((a, b) => a - b)
        .map((at) => models[at])
    : models
  // A level can only add a word some level of this agent matches; read once, and only if a model matches.
  let effortScores: number[] | undefined
  for (const model of candidates) {
    const modelWords = modelTokens(model)
    const shown = words.map((word, i) => Math.max(agentScores[i], modelWordScore(word, modelWords)))
    if (!shown.some((value, i) => value > agentScores[i])) {
      continue
    }
    effortScores ??= words.map((word) => score(word, index.effortWords))
    const scores = effortScores
    const effortQuery = shown.some((value, i) => scores[i] > value)
      ? model.efforts.filter((effort) =>
          words.some((word, i) => score(word, effortTokens(effort)) > shown[i])
        )
      : []
    const efforts = effortQuery.length ? effortQuery : [undefined]
    const literalBonus = literalTerms?.length
      ? pickerLiteralBonus(modelIdLower(model), literalTerms)
      : 0
    for (const effort of efforts) {
      const values = effort
        ? words.map((word, i) => Math.max(shown[i], score(word, effortTokens(effort))))
        : shown
      if (values.includes(0)) {
        continue
      }
      // A glued version ranks its match below every match without one, whatever the other words score.
      const penalty = values.some((value) => value < 1) ? 2 * words.length : 0
      const total = values.reduce((a, b) => a + b, 0) + literalBonus - penalty
      // Full, a match no stronger than the last kept one can't displace it: one comparison, no record.
      if (!fullAt(best, limit, total)) {
        keepBest(best, { entry, model, effort, score: total }, limit)
      }
    }
  }
}

function agentPickerSetup(
  entry: AgentPickerEntry,
  model: AgentPickerModel,
  effort?: PickerEffort
): AgentPickerSetup {
  return {
    entry,
    model,
    choices: resolveAgentChoiceLayers({
      agent: entry.agent,
      explicit: { model: model.id, ...(effort ? { options: { effort: effort.value } } : {}) },
      argumentOwner: 'defaults'
    }),
    label: [entry.label, model.label, effort?.label].filter(Boolean).join(' · ')
  }
}

function rankedSetup({ entry, model, effort, score: total }: Match): RankedSetup {
  return { setup: agentPickerSetup(entry, model, effort), score: total }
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
  ) => Match[],
  literalTerms?: readonly string[]
): RankedSetup[] {
  let best: Match[] = []
  if (combine) {
    const perEntry = entries.map((entry) => {
      const kept: Match[] = []
      rankEntryMatches(entry, words, kept, limit, literalTerms)
      return kept
    })
    best = combine(perEntry, limit, entries)
  } else {
    for (const entry of entries) {
      rankEntryMatches(entry, words, best, limit, literalTerms)
    }
  }
  return best.map(rankedSetup)
}

/** Literal id ranking: explicit named agents first, then existing cross-agent literal order. */
function shareNamedLiteralMatches(
  namedAgents: ReadonlySet<TuiAgent>
): (
  perEntry: readonly (readonly Match[])[],
  limit: number,
  entries: readonly AgentPickerEntry[]
) => Match[] {
  return (perEntry, limit, entries) => {
    if (!namedAgents.size) {
      return shareAgentPickerMatches(perEntry, limit, entries)
    }
    const group = (named: boolean, rows: number): Match[] => {
      if (rows <= 0) {
        return []
      }
      const indexes = entries.flatMap((entry, at) =>
        namedAgents.has(entry.agent) === named ? [at] : []
      )
      return indexes.length
        ? shareAgentPickerMatches(
            indexes.map((at) => perEntry[at]),
            rows,
            indexes.map((at) => entries[at])
          )
        : []
    }
    const first = group(true, limit)
    return [...first, ...group(false, limit - first.length)]
  }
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
const MATCH_ROWS = PICKER_MATCH_ROWS

function searchNamedAgentModels(
  entries: readonly AgentPickerEntry[],
  words: readonly string[],
  query: string,
  limit: number,
  lists: readonly { entry: AgentPickerEntry; models: readonly AgentPickerModel[] }[],
  priorityAgents: readonly TuiAgent[]
): AgentPickerSetup[] {
  const key = (agent: string, model: string) => `${agent}\u0000${model}`
  const orderedLists = priorityAgents.length
    ? [
        ...priorityAgents.flatMap((agent) => lists.filter(({ entry }) => entry.agent === agent)),
        ...lists.filter(({ entry }) => !priorityAgents.includes(entry.agent))
      ]
    : lists
  const namedAgents = new Set(orderedLists.map(({ entry }) => entry.agent))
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
    const taken = orderedLists.map(() => 0)
    let total = 0
    while (total < rows && orderedLists.some((list, i) => taken[i] < list.models.length)) {
      orderedLists.forEach((list, i) => {
        if (total < rows && taken[i] < list.models.length) {
          taken[i] += 1
          total += 1
        }
      })
    }
    return orderedLists.flatMap(({ entry, models }, i) =>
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

/** Whether the query explicitly names an agent other than the active tab. */
export function agentPickerQueryNamesOtherAgent(
  entries: readonly AgentPickerEntry[],
  query: string,
  paneAgent: TuiAgent | undefined
): boolean {
  if (paneAgent === undefined) {
    return false
  }
  const rawTerms = agentPickerRawQueryTerms(query)
  return (
    rawTerms.length > 0 &&
    resolveQueryAgents(entries, rawTerms).some((agent) => agent !== paneAgent)
  )
}

/**
 * Launchable agents' models a query names, at most `limit`: each named agent's own list (shared
 * evenly, one each in turn), then model and level matches, strongest first. Without a named agent,
 * `paneAgent`'s matches lead; longer queries fall back to subsequence and typo-tolerant matches.
 */
export function searchAgentPickerModels(
  entries: readonly AgentPickerEntry[],
  query: string,
  limit = AGENT_PICKER_SEARCH_LIMIT,
  paneAgent?: TuiAgent
): AgentPickerSetup[] {
  if (query.length > PICKER_FUZZY_MAX_QUERY_LENGTH) {
    return []
  }
  const words = tokens(query)
  if (!words.length) {
    return []
  }
  const rawTerms = agentPickerRawQueryTerms(query)
  const literalTerms = rawTerms.filter(agentPickerIsLiteralTerm)
  const literalProvider = literalTerms.some((term) => term.includes('/'))
  const queryAgents = resolveQueryAgents(entries, rawTerms)
  const priorityAgents = orderedPriorityAgents(entries, queryAgents, paneAgent, rawTerms)
  // Why: a bare provider alias such as "ds" also appears inside "dsh"; let regular provider
  // scoring rank DeepSeek models across agents instead of treating dsh as the only named list.
  const modelAliasOnly = rawTerms.some(
    (term) =>
      pickerModelWordAlias(term) !== undefined && !resolveQueryAgents(entries, [term]).length
  )
  const lists = modelAliasOnly
    ? []
    : filterAgentPickerEntries(entries, query)
        .filter((entry) => entry.surfaces.length)
        .map((entry) => ({
          entry,
          models: listedSearchedAgentModels(pickerModels(entry), limit)
        }))
  if (lists.length) {
    return searchNamedAgentModels(entries, words, query, limit, lists, priorityAgents)
  }
  const budget = Math.min(MATCH_ROWS, limit)
  let results: AgentPickerSetup[] = []
  if (literalProvider) {
    // A literal `provider/model` query ranks by exact id or provider prefix; explicit named agents
    // still lead, then the active tab, then the remaining entries.
    const orderedEntries = priorityAgents.length
      ? [
          ...priorityAgents.flatMap((agent) => entries.filter((entry) => entry.agent === agent)),
          ...entries.filter((entry) => !priorityAgents.includes(entry.agent))
        ]
      : entries
    const namedAgents = new Set(queryAgents)
    const matches = rankAgentPickerSetups(
      orderedEntries,
      words,
      budget,
      shareNamedLiteralMatches(namedAgents),
      literalTerms
    )
    if (namedAgents.size) {
      const orderNamed = (named: boolean) =>
        orderRankedSetups(
          matches.filter(({ setup }) => namedAgents.has(setup.entry.agent) === named),
          query
        )
      // Why: keep current-before-legacy ordering inside each group; sorting all rows together would
      // let another agent's current model move ahead of the explicitly named agent's legacy one.
      results = [...orderNamed(true), ...orderNamed(false)]
    } else {
      results = orderRankedSetups(matches, query)
    }
  } else if (priorityAgents.length) {
    const priority = new Set(priorityAgents)
    let remaining = budget
    for (const agent of priorityAgents) {
      if (remaining <= 0) {
        break
      }
      const matches = rankAgentPickerSetups(
        entries.filter((entry) => entry.agent === agent),
        words,
        budget,
        shareAgentPickerMatches,
        literalTerms
      )
      const ordered = orderRankedSetups(matches, query).slice(0, remaining)
      results.push(...ordered)
      remaining -= ordered.length
    }
    if (remaining > 0) {
      const otherMatches = rankAgentPickerSetups(
        entries.filter((entry) => !priority.has(entry.agent)),
        words,
        budget,
        shareAgentPickerMatches,
        literalTerms
      )
      results.push(...orderRankedSetups(otherMatches, query).slice(0, remaining))
    }
  } else {
    const matches = rankAgentPickerSetups(
      entries,
      words,
      budget,
      shareAgentPickerMatches,
      literalTerms
    )
    results = orderRankedSetups(matches, query)
  }
  return results.length
    ? results
    : searchAgentPickerModelsFuzzy(entries, words, query, limit, priorityAgents).map(
        (match) => rankedSetup(match).setup
      )
}
