import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'
import { agentPickerModels } from './agent-launch-picker-catalog'
import {
  AGENT_PICKER_SEARCH_LIMIT,
  filterAgentPickerEntries,
  searchAgentPickerModels,
  searchedEffortSetup,
  type AgentPickerSetup
} from './agent-launch-picker-search'
import {
  searchedEffortText,
  searchedLevels,
  searchedUltracode,
  type SearchedUltracode
} from './agent-launch-picker-search-ultracode'

const VENDOR_AGENTS: Readonly<Record<string, TuiAgent>> = {
  anthropic: 'claude',
  chatgpt: 'codex',
  google: 'antigravity',
  openai: 'codex',
  xai: 'grok'
}

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/extra[\s-]*high/g, 'xhigh')
    .split(/[\s_\-/·]+/)
    .filter(Boolean)
const compact = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** Whether one typed, missed, wrong or swapped letter separates two words. */
function oneTypoApart(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) {
    return false
  }
  let at = 0
  while (at < left.length && left[at] === right[at]) {
    at += 1
  }
  const [a, b] = [left.slice(at), right.slice(at)]
  return (
    a.slice(1) === b.slice(1) ||
    a === b.slice(1) ||
    a.slice(1) === b ||
    (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2))
  )
}

/** The models a query names with its punctuation dropped ("gpt61"), one letter off ("sonet") or only by level. */
function nearModels(entries: readonly AgentPickerEntry[], query: string): AgentPickerSetup[] {
  const typed = words(query).map(compact).filter(Boolean)
  const found: AgentPickerSetup[] = []
  const match = (
    entry: AgentPickerEntry,
    model: AgentPickerModel,
    ultracode: SearchedUltracode | undefined
  ): AgentPickerSetup | null => {
    const names = [model.label, model.id, entry.label]
    const tight = names.map(compact)
    const parts = names.flatMap(words).map(compact)
    let level: AgentPickerModel['efforts'][number] | undefined
    let mode: SearchedUltracode | undefined
    let named = false
    for (const word of typed) {
      if (
        parts.includes(word) ||
        (word.length > 1 && tight.some((name) => name.includes(word))) ||
        (word.length > 3 && parts.some((part) => oneTypoApart(word, part)))
      ) {
        named = true
        continue
      }
      const names = (choice: AgentPickerModel['efforts'][number]): boolean =>
        words(searchedEffortText(choice)).some((part) => word.length > 1 && part.startsWith(word))
      const typedLevel = searchedLevels(model).find(names)
      if (typedLevel) {
        level = typedLevel
      } else if (ultracode && names(ultracode.alone)) {
        mode = ultracode
      } else {
        return null
      }
    }
    const effort = mode ? (level ? mode.at(level) : mode.alone) : level
    if (level && !effort) {
      return null
    }
    // A level alone lists the current models that have it.
    return named || (effort && !model.isLegacy)
      ? {
          entry,
          model,
          choices: { model: model.id, ...(effort ? { options: { effort: effort.value } } : {}) },
          label: model.label,
          ...searchedEffortSetup(effort)
        }
      : null
  }
  for (const entry of entries.filter(({ surfaces }) => surfaces.length)) {
    const models = agentPickerModels(entry)
    const ultracode = searchedUltracode(entry, entry.defaultSurface === 'chat' ? models : undefined)
    for (const model of models) {
      const setup =
        typed.length && !model.hidden ? match(entry, model, ultracode.get(model.id)) : null
      if (setup && found.push(setup) >= AGENT_PICKER_SEARCH_LIMIT) {
        return found
      }
    }
  }
  return found
}

/** `searchAgentPickerModels`, also by an agent's vendor, and forgiving when nothing matches as typed. */
export function searchAgentPickerModelsForgivingly(
  entries: readonly AgentPickerEntry[],
  query: string
): AgentPickerSetup[] {
  const queryWords = words(query)
  const vendorQuery = queryWords
    .map((word) => (Object.hasOwn(VENDOR_AGENTS, word) ? VENDOR_AGENTS[word] : word))
    .join(' ')
  const hasVendorAlias = vendorQuery !== queryWords.join(' ')
  const results = searchAgentPickerModels(entries, query)
  if (hasVendorAlias) {
    const listed = new Set(results.map(({ entry, model }) => `${entry.agent}\u0000${model.id}`))
    results.unshift(
      ...searchAgentPickerModels(entries, vendorQuery).filter(
        ({ entry, model }) => !listed.has(`${entry.agent}\u0000${model.id}`)
      )
    )
  }
  // A query that names an agent is spelled right: guessing would list Copilot for "pi".
  if (results.length || filterAgentPickerEntries(entries, query).length) {
    return results.slice(0, AGENT_PICKER_SEARCH_LIMIT)
  }
  const near = nearModels(entries, query)
  return near.length || !hasVendorAlias ? near : nearModels(entries, vendorQuery)
}
