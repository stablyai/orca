// Turn rows persist context facts across restart; writes target open/newest turns and replace their namesake, so newest facts win.

import {
  contextTokensFromUsage,
  restorableSessionSpend,
  type AgentSessionContextUsage,
  type AgentSessionContextUsageCategory,
  type AgentSessionContextUsed,
  type AgentSessionContextWindow,
  type AgentSessionLiveSpend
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
  /** Running session spend and request/cache counters when reported by the agent. */
  sessionSpend?: AgentSessionLiveSpend
  /** True when the provider reported spend/usage without a measurable context window. */
  spendOnly?: true
}

type ContextFactSource = Pick<AgentJournalRenderItem, 'sequence' | 'body'>

/** Resolve each newest fact independently in any iteration order; missing parts stay absent. */
export function latestStructuredAgentContextFacts(
  items: Iterable<ContextFactSource>,
  minimumSequence = 0
): AgentSessionContextUsage {
  let used: { sequence: number; fact: AgentSessionContextUsed } | null = null
  let window: { sequence: number; fact: AgentSessionContextWindow } | null = null
  let sessionSpend: { sequence: number; fact: AgentSessionLiveSpend | null } | null = null
  for (const item of items) {
    if (isAgentSessionContextClear(item.body) && item.sequence > minimumSequence) {
      minimumSequence = item.sequence
      if (used && used.sequence <= minimumSequence) {
        used = null
      }
      if (window && window.sequence <= minimumSequence) {
        window = null
      }
      if (sessionSpend && sessionSpend.sequence <= minimumSequence) {
        sessionSpend = null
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
    const spend = restorableSessionSpend(facts)
    if (spend !== undefined && (sessionSpend === null || item.sequence >= sessionSpend.sequence)) {
      sessionSpend = { sequence: item.sequence, fact: spend }
    }
  }
  return {
    ...(used ? { used: used.fact } : {}),
    ...(window ? { window: window.fact } : {}),
    ...(sessionSpend?.fact === null
      ? { sessionSpendGap: true }
      : sessionSpend
        ? { sessionSpend: sessionSpend.fact }
        : {})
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
  const sessionSpend =
    live.sessionSpend &&
    (!persisted.sessionSpend || live.sessionSpend.capturedAt >= persisted.sessionSpend.capturedAt)
      ? live.sessionSpend
      : persisted.sessionSpend
  return {
    ...(used ? { used } : {}),
    ...(window ? { window } : {}),
    ...(live.sessionSpendGap || persisted.sessionSpendGap
      ? { sessionSpendGap: true }
      : sessionSpend
        ? { sessionSpend }
        : {})
  }
}

function summarizeStructuredAgentContextFacts({
  used: fact,
  window,
  sessionSpend: savedSpend,
  sessionSpendGap
}: AgentSessionContextUsage): StructuredAgentContextUsage | null {
  const sessionSpend = sessionSpendGap ? undefined : savedSpend
  const spendPart = sessionSpend ? { sessionSpend } : {}
  if (fact?.kind === 'report') {
    return {
      reportedModel: fact.model === 'unknown' ? undefined : fact.model,
      usedTokens: fact.usedTokens,
      windowTokens: fact.windowTokens,
      percentage: fact.percentage,
      estimated: false,
      categories: fact.categories,
      ...spendPart
    }
  }
  if (fact?.kind === 'percentage') {
    return {
      usedTokens: null,
      windowTokens: null,
      percentage: Math.round(fact.percentage),
      estimated: false,
      categories: [],
      ...spendPart
    }
  }
  // `unknown`, or a kind a newer host writes that this client cannot measure.
  if (fact?.kind !== 'estimate') {
    if (sessionSpend && sessionSpend.requestCount > 0) {
      return {
        usedTokens: null,
        windowTokens: null,
        percentage: 0,
        estimated: true,
        categories: [],
        sessionSpend,
        spendOnly: true
      }
    }
    return null
  }
  const usedTokens = contextTokensFromUsage(fact.usage)
  // The writer holds estimates back across a model change, so the newest window is this model's.
  if (!window) {
    if (sessionSpend && sessionSpend.requestCount > 0) {
      return {
        usedTokens,
        windowTokens: null,
        percentage: 0,
        estimated: true,
        categories: [],
        sessionSpend,
        spendOnly: true
      }
    }
    return null
  }
  return {
    usedTokens,
    windowTokens: window.tokens,
    percentage: Math.round((usedTokens / window.tokens) * 100),
    estimated: true,
    categories: [],
    ...spendPart
  }
}
