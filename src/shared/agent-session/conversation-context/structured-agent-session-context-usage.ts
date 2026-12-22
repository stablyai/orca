// Turn rows persist context facts across restart; writes target open/newest turns and replace their namesake, so newest facts win.

import {
  contextTokensFromUsage,
  type AgentSessionContextUsage,
  type AgentSessionContextUsageCategory,
  type AgentSessionContextUsed,
  type AgentSessionContextWindow,
  type AgentSessionCost
} from './agent-session-context-usage'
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
  /** Null, with the window, when the provider states only a percentage. */
  usedTokens: number | null
  windowTokens: number | null
  /** Rounded and unclamped, so an over-limit session reads above 100. */
  percentage: number
  /** True when the count comes from the last response rather than a report. */
  estimated: boolean
  /** The provider's breakdown; empty for an estimate. */
  categories: readonly AgentSessionContextUsageCategory[]
  sessionCostUsd?: number
  sessionStartedAt?: number
}

type ContextFactSource = Pick<AgentJournalRenderItem, 'sequence' | 'body'>

/** Resolve each newest fact independently in any iteration order; missing parts stay absent. */
export function latestStructuredAgentContextFacts(
  items: Iterable<ContextFactSource>,
  minimumSequence = 0
): AgentSessionContextUsage {
  let used: { sequence: number; fact: AgentSessionContextUsed } | null = null
  let window: { sequence: number; fact: AgentSessionContextWindow } | null = null
  let sessionCost: { sequence: number; fact: AgentSessionCost } | null = null
  let sessionStartedAt: { sequence: number; fact: number } | null = null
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
    if (facts?.sessionCost && (sessionCost === null || item.sequence >= sessionCost.sequence)) {
      sessionCost = { sequence: item.sequence, fact: facts.sessionCost }
    }
    if (
      facts?.sessionStartedAt !== undefined &&
      (sessionStartedAt === null || item.sequence >= sessionStartedAt.sequence)
    ) {
      sessionStartedAt = { sequence: item.sequence, fact: facts.sessionStartedAt }
    }
  }
  return {
    ...(used ? { used: used.fact } : {}),
    ...(window ? { window: window.fact } : {}),
    ...(sessionCost ? { sessionCost: sessionCost.fact } : {}),
    ...(sessionStartedAt ? { sessionStartedAt: sessionStartedAt.fact } : {})
  }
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

/** Fill missing loaded-window facts from the host's whole-journal answer; a floor from another epoch is ignored. */
export function selectStructuredAgentSessionContextUsage(
  journalItems: readonly AgentJournalRenderItem[],
  support: AgentSessionOptionsResult['contextUsage'],
  journalEpoch?: string | null,
  live?: AgentSessionContextUsage | null
): StructuredAgentContextUsage | null {
  return selectStructuredAgentContextUsage(
    journalItems,
    support?.current,
    support?.contextFloor && (!journalEpoch || support.contextFloor.epoch === journalEpoch)
      ? support.contextFloor.sequence
      : 0,
    live
  )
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
  const sessionCost = live.sessionCost ?? persisted.sessionCost
  const sessionStartedAt = live.sessionStartedAt ?? persisted.sessionStartedAt
  return {
    ...(used ? { used } : {}),
    ...(window ? { window } : {}),
    ...(sessionCost ? { sessionCost } : {}),
    ...(sessionStartedAt !== undefined ? { sessionStartedAt } : {})
  }
}

function summarizeStructuredAgentContextFacts({
  used: fact,
  window,
  sessionCost,
  sessionStartedAt
}: AgentSessionContextUsage): StructuredAgentContextUsage | null {
  const metrics = {
    ...(sessionCost ? { sessionCostUsd: sessionCost.totalUsd } : {}),
    ...(sessionStartedAt !== undefined ? { sessionStartedAt } : {})
  }
  if (fact?.kind === 'report') {
    return {
      reportedModel: fact.model === 'unknown' ? undefined : fact.model,
      usedTokens: fact.usedTokens,
      windowTokens: fact.windowTokens,
      percentage: fact.percentage,
      estimated: false,
      categories: fact.categories,
      ...metrics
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
    if (metrics.sessionCostUsd !== undefined || metrics.sessionStartedAt !== undefined) {
      return {
        usedTokens: null,
        windowTokens: null,
        percentage: 0,
        estimated: false,
        categories: [],
        ...metrics
      }
    }
    return null
  }
  // The writer holds estimates back across a model change, so the newest window is this model's.
  if (!window) {
    if (metrics.sessionCostUsd !== undefined || metrics.sessionStartedAt !== undefined) {
      return {
        usedTokens: null,
        windowTokens: null,
        percentage: 0,
        estimated: false,
        categories: [],
        ...metrics
      }
    }
    return null
  }
  const usedTokens = contextTokensFromUsage(fact.usage)
  return {
    usedTokens,
    windowTokens: window.tokens,
    percentage: Math.round((usedTokens / window.tokens) * 100),
    estimated: true,
    categories: [],
    ...metrics
  }
}
