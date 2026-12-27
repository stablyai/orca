import {
  PICKER_FUZZY_MAX_TERM_LENGTH,
  PICKER_FUZZY_MAX_TERMS,
  PICKER_FUZZY_SUBSEQUENCE_MIN_LENGTH,
  PICKER_MATCH_ROWS,
  agentPickerEntryWords,
  pickerAgentWordScore,
  pickerEffortWordScore,
  pickerModelWordScore
} from './agent-launch-picker-match'
import { SCORE_EXACT } from './agent-launch-picker-fuzzy-score'
import {
  effortTokens,
  modelTarget,
  pickerModels,
  type PickerEffort
} from './agent-launch-picker-model-words'
import { orderSearchedAgentPickerSetups } from './agent-launch-picker-search-share'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'

export type AgentPickerMatch = {
  entry: AgentPickerEntry
  model: AgentPickerModel
  effort?: PickerEffort
  score: number
}

const fullAt = (best: AgentPickerMatch[], limit: number, total: number): boolean =>
  best.length >= limit && total <= (best.at(-1)?.score ?? -1)

function keepBest(best: AgentPickerMatch[], match: AgentPickerMatch, limit: number): void {
  const at = best.findIndex((kept) => kept.score < match.score)
  if (at !== -1) {
    best.splice(at, 0, match)
    best.length = Math.min(best.length, limit)
  } else if (best.length < limit) {
    best.push(match)
  }
}

function entrySearchable(entry: AgentPickerEntry): boolean {
  if (!entry.surfaces.length) {
    return false
  }
  if (entry.catalogRead === 'pending' || entry.catalogRead === 'failed') {
    return false
  }
  if (entry.catalog.unavailable !== undefined) {
    return false
  }
  return !(entry.rows.length > 0 && entry.rows.every((row) => row.kind === 'chat-unavailable'))
}

// Why reused: fuzzy fallback scores every word of every model, so it keeps one small scratch array.
const shownScores = new Float64Array(PICKER_FUZZY_MAX_TERMS)

/**
 * Typo-tolerant fallback when regular search finds nothing. Hidden/running-only models and
 * unavailable or still-loading catalogs are skipped, and effort levels can supply unmatched words.
 */
export function searchAgentPickerModelsFuzzy(
  entries: readonly AgentPickerEntry[],
  words: readonly string[],
  query: string,
  limit: number,
  priorityAgents: readonly TuiAgent[]
): AgentPickerMatch[] {
  if (
    words.length > PICKER_FUZZY_MAX_TERMS ||
    words.some((word) => word.length > PICKER_FUZZY_MAX_TERM_LENGTH) ||
    !words.some((word) => word.length >= PICKER_FUZZY_SUBSEQUENCE_MIN_LENGTH)
  ) {
    return []
  }
  const budget = Math.min(PICKER_MATCH_ROWS, limit)
  const priorityBest = priorityAgents.map<AgentPickerMatch[]>(() => [])
  const otherBest: AgentPickerMatch[] = []
  for (const entry of entries) {
    if (!entrySearchable(entry)) {
      continue
    }
    const agentWords = agentPickerEntryWords(entry)
    const agentScores = words.map((word) => pickerAgentWordScore(word, agentWords))
    const group = priorityAgents.indexOf(entry.agent)
    const best = group === -1 ? otherBest : priorityBest[group]
    for (const model of pickerModels(entry)) {
      if (model.hidden || model.runningOnly) {
        continue
      }
      const target = modelTarget(model)
      let baseTotal = 0
      let baseMatched = true
      for (let index = 0; index < words.length; index += 1) {
        let wordScore = agentScores[index]
        if (wordScore < SCORE_EXACT) {
          const modelScore = pickerModelWordScore(words[index], target)
          if (modelScore > wordScore) {
            wordScore = modelScore
          }
        }
        shownScores[index] = wordScore
        if (wordScore === 0) {
          baseMatched = false
        }
        baseTotal += wordScore
      }
      let total = baseMatched ? baseTotal : -1
      let effort: PickerEffort | undefined
      if (model.efforts.length) {
        for (const candidate of model.efforts) {
          const effortWords = effortTokens(candidate)
          let effortTotal = 0
          let effortMatched = true
          for (let index = 0; index < words.length; index += 1) {
            let wordScore = shownScores[index]
            if (wordScore < SCORE_EXACT) {
              const effortScore = pickerEffortWordScore(words[index], effortWords)
              if (effortScore > wordScore) {
                wordScore = effortScore
              }
            }
            if (wordScore === 0) {
              effortMatched = false
              break
            }
            effortTotal += wordScore
          }
          if (effortMatched && effortTotal > total) {
            total = effortTotal
            effort = candidate
          }
        }
      }
      if ((!baseMatched && effort === undefined) || fullAt(best, budget, total)) {
        continue
      }
      keepBest(best, { entry, model, effort, score: total }, budget)
    }
  }
  const matches: AgentPickerMatch[] = []
  let remaining = budget
  for (const best of priorityBest) {
    if (remaining <= 0) {
      break
    }
    const ordered = orderSearchedAgentPickerSetups(best, query).slice(0, remaining)
    matches.push(...ordered)
    remaining -= ordered.length
  }
  if (remaining > 0) {
    matches.push(...orderSearchedAgentPickerSetups(otherBest, query).slice(0, remaining))
  }
  return matches
}
