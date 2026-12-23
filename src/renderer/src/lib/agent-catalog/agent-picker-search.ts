import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { uiSegmenter } from '@/i18n/ui-intl-formatters'
import { isClipboardTextByteLengthOverLimit } from '../../../../shared/clipboard/clipboard-text'

type RankedAgent = {
  agent: AgentCatalogEntry
  score: number
  index: number
}

const NO_MATCH = Number.POSITIVE_INFINITY
export const AGENT_PICKER_QUERY_MAX_BYTES = 2 * 1024

function isAgentPickerQueryTooLarge(
  query: string,
  maxBytes = AGENT_PICKER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function getAgentPickerCommandValue({
  blankValue,
  blankMatchesQuery,
  currentValue,
  filteredAgents,
  rawQuery
}: {
  blankValue: string
  blankMatchesQuery: boolean
  currentValue: AgentCatalogEntry['id'] | null
  filteredAgents: readonly AgentCatalogEntry[]
  rawQuery: string
}): string {
  const query = getAgentPickerSearchQuery(rawQuery)
  if (query === null) {
    return ''
  }
  if (!query) {
    return currentValue ?? blankValue
  }
  if (blankMatchesQuery) {
    return blankValue
  }
  return filteredAgents[0]?.id ?? ''
}

export function searchAgentPickerEntries(
  agents: readonly AgentCatalogEntry[],
  rawQuery: string
): AgentCatalogEntry[] {
  const query = getAgentPickerSearchQuery(rawQuery)
  if (query === null) {
    return []
  }
  if (!query) {
    return [...agents]
  }

  const matches: RankedAgent[] = []
  agents.forEach((agent, index) => {
    const score = scoreAgent(agent, query)
    if (score !== NO_MATCH) {
      matches.push({ agent, score, index })
    }
  })

  matches.sort((a, b) => a.score - b.score || a.index - b.index)
  return matches.map((m) => m.agent)
}

const BLANK_TERMINAL_TERMS = ['blank', 'terminal', 'shell'] as const
const BLANK_TERMINAL_ACRONYM = 'bt'
// Why: CJK labels have no spaces, so split them into words by dictionary.
const LABEL_WORDS: Intl.SegmenterOptions = { granularity: 'word' }

/** Word-prefix match on the English terms and the words of the row's shown (translated) label. */
export function agentPickerBlankTerminalMatches(rawQuery: string, shownLabel: string): boolean {
  const query = getAgentPickerSearchQuery(rawQuery)
  if (query === null) {
    return false
  }
  if (!query) {
    return true
  }
  if (query === BLANK_TERMINAL_ACRONYM) {
    return true
  }

  const label = normalizeSearchText(shownLabel)
  const words = [...uiSegmenter(LABEL_WORDS).segment(label)]
    .filter((s) => s.isWordLike)
    .map((s) => s.segment)
  const terms = [...BLANK_TERMINAL_TERMS, label, ...words]
  return query.split(' ').every((word) => terms.some((term) => term.startsWith(word)))
}

function scoreAgent(agent: AgentCatalogEntry, query: string): number {
  if (normalizeSearchText(agent.cmd) === query) {
    return -1
  }
  return Math.min(
    scoreCandidate(query, agent.label, 0),
    scoreCandidate(query, agent.id, 600, 1),
    scoreCandidate(query, agent.cmd, 650, 2),
    ...(agent.searchAliases ?? []).map((alias) => scoreCandidate(query, alias, 650, 2))
  )
}

function scoreCandidate(
  query: string,
  rawCandidate: string,
  baseScore: number,
  exactScore = baseScore
): number {
  const candidate = normalizeSearchText(rawCandidate)
  if (!candidate) {
    return NO_MATCH
  }

  if (candidate === query) {
    return exactScore
  }
  if (candidate.startsWith(query)) {
    return baseScore + 10
  }

  const substringIndex = candidate.indexOf(query)
  if (substringIndex !== -1) {
    return baseScore + 100 + substringIndex
  }

  const acronymScore = scoreAcronymQuery(query, rawCandidate)
  if (acronymScore !== NO_MATCH) {
    return baseScore + 220 + acronymScore
  }

  const fuzzyScore = scoreFuzzyQuery(query, candidate)
  if (fuzzyScore !== NO_MATCH) {
    return baseScore + 400 + fuzzyScore
  }

  return NO_MATCH
}

function scoreAcronymQuery(query: string, rawCandidate: string): number {
  const acronym = buildAcronym(rawCandidate)
  if (!acronym) {
    return NO_MATCH
  }
  if (acronym === query) {
    return 0
  }
  if (acronym.startsWith(query)) {
    return 10
  }
  return scoreFuzzyQuery(query, acronym)
}

function buildAcronym(value: string): string {
  const chars: string[] = []
  let previous = ''

  for (const char of value) {
    if (!/[a-z0-9]/i.test(char)) {
      previous = char
      continue
    }

    if (
      chars.length === 0 ||
      !/[a-z0-9]/i.test(previous) ||
      (/[a-z]/.test(previous) && /[A-Z]/.test(char))
    ) {
      chars.push(char.toLowerCase())
    }
    previous = char
  }

  return chars.join('')
}

function scoreFuzzyQuery(query: string, candidate: string): number {
  let queryIndex = 0
  let score = 0
  let lastMatchIndex = -1

  for (
    let candidateIndex = 0;
    candidateIndex < candidate.length && queryIndex < query.length;
    candidateIndex++
  ) {
    if (candidate[candidateIndex] !== query[queryIndex]) {
      continue
    }

    const gap = lastMatchIndex === -1 ? candidateIndex : candidateIndex - lastMatchIndex - 1
    score += gap
    if (isBoundary(candidate, candidateIndex)) {
      score -= 4
    }
    lastMatchIndex = candidateIndex
    queryIndex++
  }

  if (queryIndex < query.length) {
    return NO_MATCH
  }

  return score
}

function isBoundary(value: string, index: number): boolean {
  if (index === 0) {
    return true
  }
  return value[index - 1] === ' ' || value[index - 1] === '-' || value[index - 1] === '_'
}

function normalizeSearchText(value: string): string {
  let normalized = ''
  let pendingWhitespace = false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (isAgentPickerWhitespace(code)) {
      pendingWhitespace = normalized.length > 0
      continue
    }
    if (pendingWhitespace) {
      normalized += ' '
      pendingWhitespace = false
    }
    normalized += value.charAt(index).toLowerCase()
  }
  return normalized
}

function getAgentPickerSearchQuery(rawQuery: string): string | null {
  if (isAgentPickerQueryTooLarge(rawQuery)) {
    return null
  }
  return normalizeSearchText(rawQuery)
}

function isAgentPickerWhitespace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    code === 5760 ||
    (code >= 8192 && code <= 8202) ||
    code === 8232 ||
    code === 8233 ||
    code === 8239 ||
    code === 8287 ||
    code === 12288 ||
    code === 65279
  )
}
