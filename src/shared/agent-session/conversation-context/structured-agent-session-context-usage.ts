// Turn rows persist context facts across restart; writes target open/newest turns and replace their namesake, so newest facts win.

import {
  contextTokensFromUsage,
  type AgentSessionContextLastRequest,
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

export type StructuredAgentContextUsage = {
  /** Null, with the window, when the provider states only a percentage. */
  usedTokens: number | null
  windowTokens: number | null
  /** To one decimal and unclamped, so an over-limit session reads above 100. */
  percentage: number
  /** True when the count comes from the last response rather than a report. */
  estimated: boolean
  /** The provider's breakdown; empty for an estimate. */
  categories: readonly AgentSessionContextUsageCategory[]
  /** The categories are estimates scaled to a measured total. */
  breakdownEstimated?: true
  /** Only `measured` describes a cache split; absent and `unknown` both mean none is known. */
  lastRequest?: AgentSessionContextLastRequest
}

type ContextFactSource = Pick<AgentJournalRenderItem, 'sequence' | 'body'>

/** Resolve each newest fact independently in any iteration order; missing parts stay absent. */
export function latestStructuredAgentContextFacts(
  items: Iterable<ContextFactSource>,
  minimumSequence = 0
): AgentSessionContextUsage {
  let used: { sequence: number; fact: AgentSessionContextUsed } | null = null
  let window: { sequence: number; fact: AgentSessionContextWindow } | null = null
  let lastRequest: { sequence: number; fact: AgentSessionContextLastRequest } | null = null
  for (const item of items) {
    if (isAgentSessionContextClear(item.body) && item.sequence > minimumSequence) {
      minimumSequence = item.sequence
      if (used && used.sequence <= minimumSequence) {
        used = null
      }
      if (window && window.sequence <= minimumSequence) {
        window = null
      }
      if (lastRequest && lastRequest.sequence <= minimumSequence) {
        lastRequest = null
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
    if (facts?.lastRequest && (lastRequest === null || item.sequence >= lastRequest.sequence)) {
      lastRequest = { sequence: item.sequence, fact: facts.lastRequest }
    }
  }
  // A split older than the count it would sit under describes another request.
  if (used && lastRequest && lastRequest.sequence < used.sequence) {
    lastRequest = null
  }
  return {
    ...(used ? { used: used.fact } : {}),
    ...(window ? { window: window.fact } : {}),
    ...(lastRequest ? { lastRequest: lastRequest.fact } : {})
  }
}

/** Loaded rows reach the live head and outrank wholeJournal; use the host answer only for missing parts from older rows. */
function resolveStructuredAgentContextFacts(
  items: readonly AgentJournalRenderItem[],
  wholeJournal: AgentSessionContextUsage | undefined,
  minimumSequence: number,
  live: AgentSessionContextUsage | null | undefined
): AgentSessionContextUsage {
  const clearedSequence = latestAgentSessionContextClearSequence(items)
  const loaded = latestStructuredAgentContextFacts(
    items,
    Math.max(minimumSequence, clearedSequence)
  )
  const { lastRequest: olderRequest, ...fallback } =
    (clearedSequence > minimumSequence ? undefined : wholeJournal) ?? {}
  // The split belongs to the count it was written with, so it never fills in beside a loaded one.
  const persisted = {
    ...fallback,
    ...(olderRequest && !loaded.used ? { lastRequest: olderRequest } : {}),
    ...loaded
  }
  return mergeLiveContextUsage(persisted, live)
}

export function selectStructuredAgentContextUsage(
  items: readonly AgentJournalRenderItem[],
  wholeJournal?: AgentSessionContextUsage,
  minimumSequence = 0,
  live?: AgentSessionContextUsage | null
): StructuredAgentContextUsage | null {
  return summarizeStructuredAgentContextFacts(
    resolveStructuredAgentContextFacts(items, wholeJournal, minimumSequence, live)
  )
}

function contextFloorSequence(
  support: AgentSessionOptionsResult['contextUsage'],
  journalEpoch: string | null | undefined
): number {
  return support?.contextFloor && (!journalEpoch || support.contextFloor.epoch === journalEpoch)
    ? support.contextFloor.sequence
    : 0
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
    contextFloorSequence(support, journalEpoch),
    live
  )
}

/** True while a compaction, reset or model change has voided the count and nothing has restated it.
 *  The select above reads null then, as it does for a session that never reported. */
export function selectStructuredAgentContextUsagePending(
  journalItems: readonly AgentJournalRenderItem[],
  support: AgentSessionOptionsResult['contextUsage'],
  journalEpoch?: string | null,
  live?: AgentSessionContextUsage | null
): boolean {
  const { used } = resolveStructuredAgentContextFacts(
    journalItems,
    support?.current,
    contextFloorSequence(support, journalEpoch),
    live
  )
  return used?.kind === 'unknown'
}

function mergeLiveContextUsage(
  persisted: AgentSessionContextUsage,
  live: AgentSessionContextUsage | null | undefined
): AgentSessionContextUsage {
  if (!live) {
    return persisted
  }
  const { used, lastRequest } =
    live.used && (!persisted.used || live.used.capturedAt >= persisted.used.capturedAt)
      ? live
      : persisted
  const window =
    live.window && (!persisted.window || live.window.capturedAt >= persisted.window.capturedAt)
      ? live.window
      : persisted.window
  return {
    ...(used ? { used } : {}),
    ...(window ? { window } : {}),
    ...(lastRequest ? { lastRequest } : {})
  }
}

function contextPercentage(usedTokens: number, windowTokens: number): number {
  return Math.round((usedTokens / windowTokens) * 1000) / 10
}

function summarizeStructuredAgentContextFacts({
  used: fact,
  window,
  lastRequest
}: AgentSessionContextUsage): StructuredAgentContextUsage | null {
  const request = lastRequest ? { lastRequest } : {}
  if (fact?.kind === 'report') {
    return {
      usedTokens: fact.usedTokens,
      windowTokens: fact.windowTokens,
      percentage: contextPercentage(fact.usedTokens, fact.windowTokens),
      estimated: false,
      categories: fact.categories,
      ...(fact.breakdownEstimated ? { breakdownEstimated: true } : {}),
      ...request
    }
  }
  if (fact?.kind === 'percentage') {
    return {
      usedTokens: null,
      windowTokens: null,
      percentage: fact.percentage,
      estimated: false,
      categories: [],
      ...request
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
    percentage: contextPercentage(usedTokens, window.tokens),
    estimated: true,
    categories: [],
    ...request
  }
}
