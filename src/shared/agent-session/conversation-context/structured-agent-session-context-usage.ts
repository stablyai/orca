// Turn rows persist context facts across restart; writes target open/newest turns and replace their namesake, so newest facts win.

import {
  contextTokensFromUsage,
  type AgentSessionContextUsage,
  type AgentSessionContextUsageCategory,
  type AgentSessionContextUsed,
  type AgentSessionContextWindow
} from './agent-session-context-usage'
import { isAgentSessionCompactionRow } from './agent-session-compaction'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionOptionsResult } from '../options/protocol/agent-session-options-result'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'
import {
  isAgentSessionContextClear,
  latestAgentSessionContextClearSequence
} from './agent-session-context-clear'

export type StructuredAgentContextUsage = {
  /** Model the report measured, independent of the next turn's selection. */
  reportedModel?: string
  compactionCount?: number
  /** Null, with the window, when the provider states only a percentage. */
  usedTokens: number | null
  windowTokens: number | null
  /** Rounded and unclamped, so an over-limit session reads above 100. */
  percentage: number
  /** True when the count comes from the last response rather than a report. */
  estimated: boolean
  /** The provider's breakdown; empty for an estimate. */
  categories: readonly AgentSessionContextUsageCategory[]
}

type ContextFactSource = Pick<AgentJournalRenderItem, 'sequence' | 'body'>

/** Resolve each newest fact independently in any iteration order; missing parts stay absent. */
export function latestStructuredAgentContextFacts(
  items: Iterable<ContextFactSource>,
  minimumSequence = 0
): AgentSessionContextUsage {
  let used: { sequence: number; fact: AgentSessionContextUsed } | null = null
  let window: { sequence: number; fact: AgentSessionContextWindow } | null = null
  for (const item of items) {
    if (isAgentSessionContextClear(item.body) && item.sequence > minimumSequence) {
      minimumSequence = item.sequence
      if (used && used.sequence <= minimumSequence) {
        used = null
      }
      if (window && window.sequence <= minimumSequence) {
        window = null
      }
    }
    if (item.sequence <= minimumSequence) {
      continue
    }
    const facts = readAgentJournalTurn(item.body)?.contextUsage
    if (facts?.used && (used === null || item.sequence >= used.sequence)) {
      used = { sequence: item.sequence, fact: facts.used }
    }
    if (facts?.window && (window === null || item.sequence >= window.sequence)) {
      window = { sequence: item.sequence, fact: facts.window }
    }
  }
  return { ...(used ? { used: used.fact } : {}), ...(window ? { window: window.fact } : {}) }
}

/** Loaded rows reach the live head and outrank wholeJournal; use the host answer only for missing parts from older rows. */
export function selectStructuredAgentContextUsage(
  items: readonly AgentJournalRenderItem[],
  wholeJournal?: AgentSessionContextUsage,
  minimumSequence = 0,
  live?: AgentSessionContextUsage | null
): StructuredAgentContextUsage | null {
  const clearedSequence = latestAgentSessionContextClearSequence(items)
  const loaded = latestStructuredAgentContextFacts(
    items,
    Math.max(minimumSequence, clearedSequence)
  )
  const fallback = clearedSequence > minimumSequence ? undefined : wholeJournal
  const persisted = { ...fallback, ...loaded }
  return summarizeStructuredAgentContextFacts(mergeLiveContextUsage(persisted, live))
}

function contextUsageFloor(
  support: AgentSessionOptionsResult['contextUsage'],
  journalEpoch?: string | null
): number {
  const floor = support?.contextFloor
  return floor && (!journalEpoch || floor.epoch === journalEpoch) ? floor.sequence : 0
}

/** Fill missing loaded-window facts from the host's whole-journal answer; a floor from another epoch is ignored. */
export function selectStructuredAgentSessionContextUsage(
  journalItems: readonly AgentJournalRenderItem[],
  support: AgentSessionOptionsResult['contextUsage'],
  journalEpoch?: string | null,
  live?: AgentSessionContextUsage | null
): StructuredAgentContextUsage | null {
  const floor = contextUsageFloor(support, journalEpoch)
  return selectStructuredAgentContextUsage(journalItems, support?.current, floor, live)
}

export type CompactionsOnly = { percentage: null; compactionCount: number }
export type StructuredAgentContextCard = StructuredAgentContextUsage | CompactionsOnly

export function selectStructuredAgentSessionContextCard(
  journalItems: readonly AgentJournalRenderItem[],
  support: AgentSessionOptionsResult['contextUsage'],
  journalEpoch?: string | null,
  live?: AgentSessionContextUsage | null
): StructuredAgentContextCard | null {
  const floor = contextUsageFloor(support, journalEpoch)
  const usage = selectStructuredAgentContextUsage(journalItems, support?.current, floor, live)
  const saved = support?.current.compactions
  const cleared = Math.max(floor, latestAgentSessionContextClearSequence(journalItems))
  // Only add live completions newer than the host snapshot, even when older pages load.
  const current =
    saved && (!journalEpoch || saved.epoch === journalEpoch) && saved.latestSequence > cleared
      ? saved
      : undefined
  let compactionCount = current?.count ?? 0
  for (const item of journalItems) {
    if (
      item.sequence > (current?.latestSequence ?? cleared) &&
      isAgentSessionCompactionRow(item.body) &&
      isRootAgentJournalItem(item)
    ) {
      compactionCount++
    }
  }
  if (usage) {
    return { ...usage, compactionCount }
  }
  return compactionCount > 0 ? { percentage: null, compactionCount } : null
}

function mergeLiveContextUsage(
  persisted: AgentSessionContextUsage,
  live: AgentSessionContextUsage | null | undefined
): AgentSessionContextUsage {
  if (!live) {
    return persisted
  }
  const used =
    live.used && (!persisted.used || live.used.capturedAt >= persisted.used.capturedAt)
      ? live.used
      : persisted.used
  const window =
    live.window && (!persisted.window || live.window.capturedAt >= persisted.window.capturedAt)
      ? live.window
      : persisted.window
  return {
    ...(used ? { used } : {}),
    ...(window ? { window } : {})
  }
}

function summarizeStructuredAgentContextFacts({
  used: fact,
  window
}: AgentSessionContextUsage): StructuredAgentContextUsage | null {
  if (fact?.kind === 'report') {
    return {
      reportedModel: fact.model === 'unknown' ? undefined : fact.model,
      usedTokens: fact.usedTokens,
      windowTokens: fact.windowTokens,
      percentage: fact.percentage,
      estimated: false,
      categories: fact.categories
    }
  }
  if (fact?.kind === 'percentage') {
    return {
      usedTokens: null,
      windowTokens: null,
      percentage: Math.round(fact.percentage),
      estimated: false,
      categories: []
    }
  }
  // `unknown`, or a kind a newer host writes that this client cannot measure.
  if (fact?.kind !== 'estimate') {
    return null
  }
  // The writer holds estimates back across a model change, so the newest window is this model's.
  if (!window) {
    return null
  }
  const usedTokens = contextTokensFromUsage(fact.usage)
  return {
    usedTokens,
    windowTokens: window.tokens,
    percentage: Math.round((usedTokens / window.tokens) * 100),
    estimated: true,
    categories: []
  }
}
