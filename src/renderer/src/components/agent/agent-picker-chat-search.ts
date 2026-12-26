import { NATIVE_CHAT_AGENTS } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import type {
  AgentPickerEntry,
  AgentPickerModel
} from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerCatalogAuthoritative } from '#shared/agent-launch/picker/agent-launch-picker-authority'
import { agentPickerModels } from '#shared/agent-launch/picker/agent-launch-picker-catalog'
import { agentPickerSurfaceReady } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import {
  AGENT_PICKER_SEARCH_LIMIT,
  agentPickerSearchTokens,
  searchAgentPickerModelFallback,
  searchAgentPickerModels
} from '#shared/agent-launch/picker/agent-launch-picker-search'
import { getMatchRank } from '#shared/native-chat/input/composer/native-chat-picker-match-rank'
import { toComposedSearchQuery } from '#shared/quick-open/quick-open-path-search'
import {
  getSettingsSearchTypoScript,
  isWithinOneSettingsSearchEdit,
  SETTINGS_SEARCH_ALL_WORDS_MAX_TOKENS
} from '../settings/search/settings-search-fuzzy'

const aliases = new Map([
  ['cc', 'claude'],
  ['cl', 'claude'],
  ['ant', 'antigravity'],
  ['agy', 'antigravity']
])

const compactNames = new WeakMap<AgentPickerModel, string[]>()

// A provider/model id can be typed model first, without its version or the provider's suffix.
function compactModelNames(model: AgentPickerModel): string[] {
  let names = compactNames.get(model)
  if (!names) {
    const id = model.id.toLowerCase()
    const slash = id.indexOf('/')
    const left = slash > 0 && id.match(/^[a-z]{2,}/)?.[0]
    const right = left && id.slice(slash + 1).match(/^[a-z]{2,}/)?.[0]
    names = left && right ? [right + left, left + right] : []
    compactNames.set(model, names)
  }
  return names
}

// Match the unbroken provider name before fuzzy matching splits the model
// into tokens. A typo in the model must not switch an explicit provider.
function requestedProvider(
  entries: readonly AgentPickerEntry[],
  input: readonly string[],
  agentWord?: string
): string | undefined {
  const names = input
    .flatMap((word) => word.split('/'))
    .filter((part) => part && part !== agentWord)
  if (!names.length) {
    return undefined
  }
  const known = new Set<string>()
  for (const entry of entries) {
    for (const model of agentPickerModels(entry)) {
      const slash = model.id.indexOf('/')
      if (slash > 0 && !model.hidden && !model.runningOnly) {
        known.add(model.id.slice(0, slash).toLowerCase())
      }
    }
  }
  // Match the longest whole ID anywhere in a joined query. The hyphen
  // inside openai-codex belongs to the provider, not to the model.
  let provider = names.find((word) => known.has(word))
  if (!provider && (agentWord || input.length > 1 || input[0].includes('/'))) {
    for (const id of known) {
      if (id.length <= (provider?.length ?? 0)) {
        continue
      }
      if (
        names.some((word) => {
          const start = word.indexOf(id)
          const end = start + id.length
          return (
            start !== -1 &&
            (start === 0 || /[-_]/.test(word[start - 1])) &&
            (end === word.length || /[-_]/.test(word[end]))
          )
        })
      ) {
        provider = id
      }
    }
  }
  return provider && `${provider}/`
}

function fallbackScore(terms: readonly string[], provider?: string) {
  const queries = terms.map((term) => {
    const script = getSettingsSearchTypoScript(term)
    return {
      term,
      query: /^[a-z]{3,32}$/.test(term) ? toComposedSearchQuery(term) : null,
      typo:
        script &&
        ((word: string) =>
          Math.abs(term.length - word.length) <= 1 &&
          /^[a-z]+$/.test(word) &&
          isWithinOneSettingsSearchEdit(term, word, script))
    }
  })
  return (model: AgentPickerModel, words: readonly string[]): number => {
    if (provider && !model.id.toLowerCase().startsWith(provider)) {
      return 0
    }
    let score = 2
    for (const { term, query, typo } of queries) {
      if (words.some((word) => word === term || (term.length >= 2 && word.startsWith(term)))) {
        continue
      }
      if (term === 'ds' && words.some((word) => word.startsWith('deepseek'))) {
        continue
      }
      if (!query) {
        return 0
      }
      const names = compactModelNames(model)
      if (
        getMatchRank({ name: model.id, displayName: model.label, aliases: names }, query, false) !==
        null
      ) {
        continue
      }
      if (!typo || score === 1 || !(words.some(typo) || names.some(typo))) {
        return 0
      }
      score = 1
    }
    return score
  }
}

export function searchChatPicker(
  available: readonly AgentPickerEntry[],
  pane: AgentPickerEntry['agent'],
  rawQuery: string,
  agents = available,
  runningAgent?: AgentPickerEntry['agent']
) {
  const raw = rawQuery.trim().toLowerCase()
  const input = raw.split(/[\s·]+/)
  const agentFor = (word: string) =>
    aliases.get(word) ?? agents.find((entry) => entry.agent === word)?.agent
  const ready = available.filter(
    (entry) =>
      entry.surfaces.includes('chat') &&
      !entry.structuredDefaultsPending &&
      agentPickerSurfaceReady(entry, 'chat') &&
      // New-chat availability must not drop the running picker's models when a probe
      // replaces its live catalog. The fallback below still skips unavailable agents.
      (entry.agent === runningAgent || !entry.rows.some((row) => row.kind === 'chat-unavailable'))
  )
  // A label like "GPT 5.3 Codex Spark" can include an agent name. Look in
  // the other agent's catalog before the display limit discards a match.
  const qualifiers = input.filter(agentFor)
  const candidate = qualifiers[0]
  const other = qualifiers.find((word) => agentFor(word) !== agentFor(candidate))
  const inLabel = (model: AgentPickerModel) =>
    agentPickerSearchTokens(model.label).includes(candidate)
  const matches =
    candidate && !other && candidate !== input[0] ? searchAgentPickerModels(ready, raw) : []
  // "sonnet claude" and "claude sonnet" should select the same agent.
  const label = other
    ? ready.some(
        (entry) =>
          entry.agent === agentFor(other) &&
          agentPickerModels(entry).some(
            (model) => !model.hidden && !model.runningOnly && inLabel(model)
          )
      )
    : !matches.some(({ entry }) => entry.agent === agentFor(candidate)) &&
      matches.some(({ model }) => inLabel(model))
  const scope = label ? other : candidate
  const parts = scope || label ? input : agentPickerSearchTokens(raw)
  const first = parts[0]
  // Do not treat the suffix of a provider like openai-codex as a second agent.
  const agentWord =
    scope ?? (label ? undefined : agentFor(first) ? first : parts.find((word) => aliases.has(word)))
  const prefix =
    !label && !agentWord && parts.length > 1 && first.length >= 3
      ? agents.filter((entry) => entry.agent.startsWith(first))
      : []
  const named = agentWord ? agentFor(agentWord) : prefix.length === 1 ? prefix[0].agent : undefined
  const words = parts.map((word) => (named && word === (agentWord ?? first) ? named : word))
  const entries = named ? available.filter((entry) => entry.agent === named) : available
  const query = named ? words.join(' ') : raw
  const eligible = ready.filter((entry) => entries.includes(entry))
  // A pasted path is more specific than a provider, which in turn is more
  // specific than a model fragment. Keep that precedence in either word order.
  const catalog = scope ? eligible : ready
  const provider = requestedProvider(catalog, input, agentWord)
  const paths = input.filter((word) => word.includes('/'))
  const ids = paths.length ? paths : named ? input.filter((word) => word.includes('-')) : []
  if (provider || ids.length) {
    // A single name can be a model on this tab and a provider on another.
    // Preserve the current tab's ranking before applying the cross-tab limit.
    if (provider && !named && input.length === 1 && !paths.length) {
      const active = searchAgentPickerModels(
        eligible.filter((entry) => entry.agent === pane),
        raw
      ).filter(({ model }) =>
        [model.id, model.label].some(
          (value) => value.toLowerCase().startsWith(raw) || value.toLowerCase().includes(`/${raw}`)
        )
      )
      if (active.length) {
        const others = searchAgentPickerModels(
          catalog.filter((entry) => entry.agent !== pane),
          raw
        ).filter(({ model }) => model.id.toLowerCase().startsWith(provider))
        return {
          entries,
          query,
          results: [...active, ...others].slice(0, AGENT_PICKER_SEARCH_LIMIT)
        }
      }
    }
    const rows = searchAgentPickerModels(catalog, scope ? query : raw)
    const literal = rows.filter(({ entry, model }) => {
      const full = model.id.toLowerCase()
      if (provider) {
        // A routed ID can itself start with a provider, e.g.
        // openrouter/google/gemini. Keep the active tab's literal match.
        return (
          full.startsWith(provider) ||
          (!named && entry.agent === pane && full.includes(`/${provider}`))
        )
      }
      return ids.every((id) => {
        return (
          full.startsWith(id) ||
          full.includes(`/${id}`) ||
          (!scope && id.includes('-') && full.includes(`-${id}`))
        )
      })
    })
    if (literal.length) {
      literal.sort(
        (a, b) =>
          Number(b.entry.agent === pane) - Number(a.entry.agent === pane) ||
          Number(ids.includes(b.model.id.toLowerCase())) -
            Number(ids.includes(a.model.id.toLowerCase()))
      )
      return { entries: scope ? entries : available, query: raw, results: literal }
    }
  }
  const active = eligible.filter((entry) => entry.agent === pane)
  const others = eligible.filter((entry) => entry.agent !== pane)
  const results = [
    ...searchAgentPickerModels(active, query),
    ...searchAgentPickerModels(others, query)
  ].slice(0, AGENT_PICKER_SEARCH_LIMIT)
  const terms = agentPickerSearchTokens(words.filter((word) => word !== named).join(' '))
  // A menu reload can temporarily remove the intended agent. Keep regular model
  // matches, but never guess a different agent for a misspelled scoped query.
  const missingAgent =
    !named &&
    terms.length > 1 &&
    terms.some(
      (term) => term.length >= 3 && NATIVE_CHAT_AGENTS.some((agent) => agent.startsWith(term))
    )
  if (
    !missingAgent &&
    !results.length &&
    terms.length <= SETTINGS_SEARCH_ALL_WORDS_MAX_TOKENS &&
    terms.some((term) => term.length >= 3 || (named && term === 'ds'))
  ) {
    const listed = [...active, ...others].filter(
      (entry) =>
        !entry.rows.some((row) => row.kind === 'chat-unavailable') &&
        agentPickerCatalogAuthoritative(entry) &&
        !entry.catalog.unavailable &&
        !entry.defaultsPending
    )
    results.push(...searchAgentPickerModelFallback(listed, query, fallbackScore(terms, provider)))
    results.sort((a, b) => Number(b.entry.agent === pane) - Number(a.entry.agent === pane))
  }
  return { entries, query, results }
}
