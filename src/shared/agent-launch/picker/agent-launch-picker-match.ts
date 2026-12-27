import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry } from './agent-launch-picker'
import {
  PICKER_FUZZY_MAX_TERM_LENGTH,
  editDistanceAtMost,
  isWithinOnePickerEdit
} from './agent-launch-picker-edit'
import {
  SCORE_EXACT,
  SCORE_PREFIX,
  SCORE_TYPO,
  SCORE_TYPO_TWO,
  splitWordScore,
  subsequenceScore
} from './agent-launch-picker-fuzzy-score'

export { PICKER_FUZZY_MAX_TERM_LENGTH } from './agent-launch-picker-edit'
export { PICKER_FUZZY_SUBSEQUENCE_MIN_LENGTH } from './agent-launch-picker-fuzzy-score'

// Spaces, dashes, slashes, colons and dots inside a word read alike, so "deepseek 4" finds "deepseek-v4.1-flash".
const SEPARATORS = /[\s_\-/·:.]+/
const ALPHA_DIGIT_RUNS = /[a-z]+|[0-9]+/g
const LITERAL_TERM = /[/\-.:_]/

export const PICKER_FUZZY_MAX_TERMS = 8
export const PICKER_FUZZY_MAX_QUERY_LENGTH = 256
export const PICKER_MATCH_ROWS = 24

const PICKER_FUZZY_TYPO_MIN_LENGTH = 4
const PICKER_FUZZY_TYPO_TWO_MIN_LENGTH = 6

const AGENT_SEARCH_ALIASES: Partial<Record<TuiAgent, readonly string[]>> = {
  antigravity: ['agy', 'ant'],
  claude: ['cc', 'cl']
}

// Why: `codex ds` and provider abbreviations should reach DeepSeek models without naming an agent.
const MODEL_WORD_ALIASES: Record<string, string> = { ds: 'deepseek' }

/** Query and model words share one normalization, so "extra high" matches an effort's "xhigh". */
export function agentPickerSearchTokens(value: string): string[] {
  const raw = value
    .toLowerCase()
    .replace(/extra[\s-]*high/g, 'xhigh')
    .split(SEPARATORS)
    .filter(Boolean)
  const tokens: string[] = []
  for (const token of raw) {
    tokens.push(token)
    const runs = token.match(ALPHA_DIGIT_RUNS)
    if (!runs || runs.length < 2) {
      continue
    }
    for (const run of runs) {
      if (run === token) {
        continue
      }
      // Why: "4" from "v4" lets "deepseek 4" match; a lone letter like "v" would add noise.
      if (run.length >= 2 || (run.charCodeAt(0) >= 48 && run.charCodeAt(0) <= 57)) {
        tokens.push(run)
      }
    }
  }
  return tokens
}

/** Raw whitespace terms, before separators split literal ids like `cc/claude-sonnet-4-6` or `gpt-5.3-codex`. */
export function agentPickerRawQueryTerms(value: string): string[] {
  return value.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

export function agentPickerIsLiteralTerm(term: string): boolean {
  return LITERAL_TERM.test(term)
}

export type PickerMatchTarget = {
  readonly words: readonly string[]
  readonly joined: string
  readonly wordStarts: Uint8Array
}

export function agentPickerEntryAliases(
  entry: Pick<AgentPickerEntry, 'agent' | 'aliases'>
): readonly string[] {
  const builtIn = AGENT_SEARCH_ALIASES[entry.agent] ?? []
  return entry.aliases?.length ? [...builtIn, ...entry.aliases] : builtIn
}

const agentWordsByEntry = new WeakMap<object, readonly string[]>()
const agentNamesByEntry = new WeakMap<object, readonly string[]>()

export function agentPickerEntryWords(
  entry: Pick<AgentPickerEntry, 'agent' | 'label' | 'aliases'>
): readonly string[] {
  let words = agentWordsByEntry.get(entry)
  if (!words) {
    words = agentPickerSearchTokens(
      [entry.agent, entry.label, ...agentPickerEntryAliases(entry)].join(' ')
    )
    agentWordsByEntry.set(entry, words)
  }
  return words
}

function agentPickerEntryNames(
  entry: Pick<AgentPickerEntry, 'agent' | 'label' | 'aliases'>
): readonly string[] {
  let names = agentNamesByEntry.get(entry)
  if (!names) {
    names = [entry.agent, entry.label, ...agentPickerEntryAliases(entry)].map((name) =>
      name.toLowerCase()
    )
    agentNamesByEntry.set(entry, names)
  }
  return names
}

/** Agents raw query terms name: exact id/alias, else a unique shortest prefix, else a unique one-edit typo. */
export function resolveQueryAgents(
  entries: readonly AgentPickerEntry[],
  terms: readonly string[]
): TuiAgent[] {
  const agents = new Set<TuiAgent>()
  for (const term of terms) {
    // Why: hyphenated agent ids like `qwen-code` are literal-looking but still name an agent.
    const exactId = entries.filter((entry) => entry.agent.toLowerCase() === term)
    if (exactId.length) {
      exactId.forEach((entry) => agents.add(entry.agent))
      continue
    }
    if (agentPickerIsLiteralTerm(term)) {
      continue
    }
    const exact = entries.filter((entry) => agentPickerEntryNames(entry).includes(term))
    if (exact.length) {
      exact.forEach((entry) => agents.add(entry.agent))
      continue
    }
    if (term.length >= 3) {
      let shortest = Infinity
      let matched: TuiAgent | undefined
      let tied = false
      for (const entry of entries) {
        for (const name of agentPickerEntryNames(entry)) {
          if (!name.startsWith(term)) {
            continue
          }
          if (name.length < shortest) {
            shortest = name.length
            matched = entry.agent
            tied = false
          } else if (name.length === shortest && matched !== entry.agent) {
            tied = true
          }
        }
      }
      if (matched && !tied) {
        agents.add(matched)
        continue
      }
    }
    if (term.length >= PICKER_FUZZY_TYPO_MIN_LENGTH) {
      let matched: TuiAgent | undefined
      let tied = false
      for (const entry of entries) {
        for (const name of agentPickerEntryNames(entry)) {
          if (name.length < 3 || !isWithinOnePickerEdit(term, name)) {
            continue
          }
          if (!matched) {
            matched = entry.agent
          } else if (matched !== entry.agent) {
            tied = true
          }
        }
      }
      if (matched && !tied) {
        agents.add(matched)
      }
    }
  }
  return [...agents]
}

/** One target per model, with repeated words dropped so a label cannot supply a second match for one word. */
export function pickerMatchTarget(words: readonly string[]): PickerMatchTarget {
  const unique: string[] = []
  const seen = new Set<string>()
  let joined = ''
  const starts: number[] = []
  for (const word of words) {
    if (seen.has(word)) {
      continue
    }
    seen.add(word)
    starts.push(joined.length)
    unique.push(word)
    joined += word
  }
  const wordStarts = new Uint8Array(joined.length)
  for (const start of starts) {
    wordStarts[start] = 1
  }
  return { words: unique, joined, wordStarts }
}

function wordMatchScore(term: string, word: string, typoMinLength: number): number {
  if (word === term) {
    return SCORE_EXACT
  }
  if (term.length >= 2 && word.startsWith(term)) {
    return SCORE_PREFIX
  }
  const lengthGap = Math.abs(word.length - term.length)
  if (term.length >= typoMinLength && lengthGap <= 1 && isWithinOnePickerEdit(term, word)) {
    return SCORE_TYPO
  }
  if (
    term.length >= PICKER_FUZZY_TYPO_TWO_MIN_LENGTH &&
    lengthGap <= 2 &&
    editDistanceAtMost(term, word, 2) <= 2
  ) {
    return SCORE_TYPO_TWO
  }
  return 0
}

function directWordScore(term: string, words: readonly string[], typoMinLength: number): number {
  let best = 0
  for (const word of words) {
    const score = wordMatchScore(term, word, typoMinLength)
    if (score === SCORE_EXACT) {
      return score
    }
    if (score > best) {
      best = score
    }
  }
  return best
}

export function pickerModelWordAlias(term: string): string | undefined {
  return MODEL_WORD_ALIASES[term]
}

/** Agent names take exact, prefix and typo matches only: subsequences would mistake model words for agents. */
/** Agent names take exact, prefix and typo matches only: subsequences would mistake model words for agents. */
export function pickerAgentWordScore(term: string, words: readonly string[]): number {
  if (term.length > PICKER_FUZZY_MAX_TERM_LENGTH) {
    return 0
  }
  return directWordScore(term, words, PICKER_FUZZY_TYPO_MIN_LENGTH)
}

export function pickerEffortWordScore(term: string, words: readonly string[]): number {
  if (term.length > PICKER_FUZZY_MAX_TERM_LENGTH) {
    return 0
  }
  return directWordScore(term, words, PICKER_FUZZY_TYPO_MIN_LENGTH)
}

/** Best fallback score for one query term against a model's provider, id and label words. */
export function pickerModelWordScore(term: string, target: PickerMatchTarget): number {
  if (term.length > PICKER_FUZZY_MAX_TERM_LENGTH) {
    return 0
  }
  let best = directWordScore(term, target.words, PICKER_FUZZY_TYPO_MIN_LENGTH)
  const alias = MODEL_WORD_ALIASES[term]
  if (alias && target.words.includes(alias)) {
    best = Math.max(best, SCORE_PREFIX)
  }
  if (best >= SCORE_TYPO) {
    return best
  }
  const subsequence = subsequenceScore(term, target)
  if (subsequence > best) {
    best = subsequence
  }
  const split = splitWordScore(term, target.words)
  if (split > best) {
    best = split
  }
  return best
}

/** Exact model id, provider prefix or trailing model-id segment outranks tokenized matches. */
export function pickerLiteralBonus(modelId: string, literalTerms: readonly string[]): number {
  let bonus = 0
  for (const term of literalTerms) {
    let value = 0
    if (modelId === term) {
      value = 12
    } else if (modelId.startsWith(term)) {
      value = 10
    } else if (modelId.endsWith(`/${term}`)) {
      value = 8
    }
    if (value > bonus) {
      bonus = value
    }
  }
  return bonus
}
