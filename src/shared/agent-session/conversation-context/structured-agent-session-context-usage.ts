// Turn rows persist context facts across restart; writes target open/newest turns and replace their namesake, so newest facts win.

import {
  contextTokensFromUsage,
  type AgentSessionContextUsage,
  type AgentSessionContextUsageCategory,
  type AgentSessionContextUsed,
  type AgentSessionContextWindow
} from './agent-session-context-usage'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionOptionsResult } from '../options/protocol/agent-session-options-result'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'
import {
  isAgentSessionContextClear,
  latestAgentSessionContextClearSequence
} from './agent-session-context-clear'

export const AGENT_CONTEXT_USAGE_BASES = [
  'reported',
  'estimated',
  'percentage-only',
  'unknown'
] as const

export type AgentContextUsageBasis = (typeof AGENT_CONTEXT_USAGE_BASES)[number]

/** Read-only context window occupancy snapshot for plugins and CLI JSON. */
export type AgentContextUsageSummary = {
  usedTokens: number | null
  capacityTokens: number | null
  percentage: number | null
  basis: AgentContextUsageBasis
  capturedAt: number | null
}

/** Effective model, reasoning effort, and context occupancy for a chat or agent session. */
export type AgentSessionInfoSummary = {
  modelId: string | null
  reasoningEffort: string | null
  contextUsage: AgentContextUsageSummary | null
}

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

export function mergeLiveContextUsage(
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

function roundUsagePercentage(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 10) / 10 : null
}

function finiteTimestamp(value: number): number | null {
  return Number.isFinite(value) ? value : null
}

/** Read-only occupancy summary for plugins and CLI JSON; null when usage was never reported. */
export function summarizeAgentContextUsage(
  persisted: AgentSessionContextUsage | null | undefined,
  live?: AgentSessionContextUsage | null
): AgentContextUsageSummary | null {
  const { used: fact, window } = mergeLiveContextUsage(persisted ?? {}, live)
  if (!fact) {
    return null
  }
  const windowTokens =
    window && Number.isFinite(window.tokens) && window.tokens > 0 ? window.tokens : null
  if (fact.kind === 'report') {
    const usedTokens =
      Number.isFinite(fact.usedTokens) && fact.usedTokens >= 0 ? fact.usedTokens : null
    const capacityTokens =
      Number.isFinite(fact.windowTokens) && fact.windowTokens > 0 ? fact.windowTokens : null
    const percentage =
      roundUsagePercentage(fact.percentage) ??
      (usedTokens !== null && capacityTokens !== null
        ? roundUsagePercentage((usedTokens / capacityTokens) * 100)
        : null)
    return {
      usedTokens,
      capacityTokens,
      percentage,
      basis: 'reported',
      capturedAt: finiteTimestamp(fact.capturedAt)
    }
  }
  if (fact.kind === 'percentage') {
    return {
      usedTokens: null,
      capacityTokens: null,
      percentage: roundUsagePercentage(fact.percentage),
      basis: 'percentage-only',
      capturedAt: finiteTimestamp(fact.capturedAt)
    }
  }
  if (fact.kind === 'estimate') {
    const rawUsed = contextTokensFromUsage(fact.usage)
    const usedTokens = Number.isFinite(rawUsed) && rawUsed >= 0 ? rawUsed : null
    const percentage =
      usedTokens !== null && windowTokens !== null
        ? roundUsagePercentage((usedTokens / windowTokens) * 100)
        : null
    return {
      usedTokens,
      capacityTokens: windowTokens,
      percentage,
      basis: 'estimated',
      capturedAt: finiteTimestamp(fact.capturedAt)
    }
  }
  if (fact.kind === 'unknown') {
    return {
      usedTokens: null,
      capacityTokens: windowTokens,
      percentage: null,
      basis: 'unknown',
      capturedAt: finiteTimestamp(fact.capturedAt)
    }
  }
  return null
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
