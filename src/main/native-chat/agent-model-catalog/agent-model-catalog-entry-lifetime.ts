import { fillUnknownModelEfforts } from '#shared/agent-session/options/model-catalog/agent-session-model-efforts'
import {
  isPersistedAgentModelCatalogEntryFresh,
  withAgentModelCatalogVerification
} from './agent-model-catalog-hydration'
import {
  agentModelCatalogFactsChanged,
  verifiedDiscoveryEntry,
  type AgentModelListingReading
} from './agent-model-catalog-discovery-verification'
import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { seenAgentModelRows, seenRowsTiebreak, withSeenRows } from './agent-model-catalog-seen-rows'
import {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  type AgentModelCatalogFailures
} from './agent-model-catalog-failures'
import type { AgentModelCatalogPersistence } from './agent-model-catalog-persistence'
import type { createAgentModelEffortDiscovery } from './agent-model-catalog-effort-discovery'
import {
  agentModelCatalogEntryWithSuccess,
  entryWithConfiguredDefault,
  type AgentModelCatalogConfiguredChoice,
  type AgentModelCatalogEntry,
  type AgentModelCatalogSuccess,
  type AgentModelCatalogSource
} from './agent-model-catalog-entry'
import { agentModelCatalogListingKey } from './agent-model-catalog-listing-key'

export function evictAgentModelCatalogEntries(
  entries: Map<string, AgentModelCatalogEntry>,
  dueEntries: Set<string>,
  partialAttempts: Map<string, { agent: string; at: number }>,
  cap: number,
  retiredObservations: Set<string>
): boolean {
  const before = entries.size
  for (const key of entries.keys()) {
    if (entries.size <= cap) {
      break
    }
    entries.delete(key)
    dueEntries.delete(key)
    partialAttempts.delete(key)
    retiredObservations.delete(key)
  }
  return entries.size < before
}

export function retireAgentModelCatalogObservations(
  entries: ReadonlyMap<string, AgentModelCatalogEntry>,
  dueEntries: Set<string>,
  retiredObservations: Set<string>,
  partialAttempts: Map<string, { agent: string; at: number }>,
  agent: string
): void {
  for (const entry of entries.values()) {
    if (entry.agent === agent) {
      dueEntries.add(entry.fingerprint)
      retiredObservations.add(entry.fingerprint)
    }
  }
  for (const [key, attempt] of partialAttempts) {
    if (attempt.agent === agent) {
      partialAttempts.delete(key)
    }
  }
}

export function agentModelCatalogLaunchAgents(
  revisions: ReadonlyMap<string, number>,
  entries: ReadonlyMap<string, AgentModelCatalogEntry>
): Set<string> {
  return new Set([...revisions.keys(), ...[...entries.values()].map((entry) => entry.agent)])
}

export function createAgentModelCatalogEntryFactory(
  entries: ReadonlyMap<string, AgentModelCatalogEntry>,
  retiredObservations: ReadonlySet<string>,
  now: () => number
) {
  return (
    fingerprint: string,
    agent: string,
    success: AgentModelCatalogSuccess,
    source: AgentModelCatalogSource,
    accountKnown = true
  ) => {
    const previous = retiredObservations.has(fingerprint) ? undefined : entries.get(fingerprint)
    // A later write is newer even within one millisecond, so an equally long probe replaces a chat's.
    const clock = now()
    const at = Math.max(clock, seenRowsTiebreak(agent, previous))
    return withSeenRows(
      agentModelCatalogEntryWithSuccess(
        previous,
        { agent, fingerprint },
        success,
        source,
        at,
        accountKnown
      ),
      // The retry is 5 minutes of the clock, whatever order the listings were stamped in.
      seenAgentModelRows(agent, previous?.seen, success.models, source, clock)
    )
  }
}

type AgentModelCatalogSuccessState = {
  startedAt?: number
  entries: Map<string, AgentModelCatalogEntry>
  retiredObservations: Set<string>
  dueEntries: Set<string>
  failures: AgentModelCatalogFailures
  efforts: ReturnType<typeof createAgentModelEffortDiscovery>
  now: () => number
  persistenceTtlMs: number
  inputStampFor: (fingerprint: string) => string | null | undefined
  persistence: AgentModelCatalogPersistence | null
  evict: () => void
}

function recordOfflineFallback(
  state: AgentModelCatalogSuccessState,
  fingerprint: string,
  agent: string
): void {
  state.dueEntries.add(fingerprint)
  state.failures.probeFailed(
    fingerprint,
    agent,
    new Error('codex model listing fell back to bundled catalog')
  )
}

/** Live listings cannot clear discovery failures or account-unavailability verdicts. */
function settleAgentModelDiscovery(
  state: AgentModelCatalogSuccessState,
  fingerprint: string,
  success: AgentModelCatalogSuccess,
  reading: AgentModelListingReading
): void {
  const { agent, settled, accountKnown, halfFinished, offlineFallback } = reading
  if (offlineFallback && agent !== 'dsh') {
    recordOfflineFallback(state, fingerprint, agent)
  } else {
    if (settled && !halfFinished) {
      state.dueEntries.delete(fingerprint)
    }
    if ((settled && accountKnown) || success.unavailable) {
      state.failures.listed(fingerprint, agent, success.origin, success.unavailable)
    }
  }
  if (settled && independentAgentModelCatalog(agent)) {
    state.efforts.catalogAttempted(fingerprint, agent, offlineFallback || success.complete === true)
  }
}

function dshStartupFallback(
  state: AgentModelCatalogSuccessState,
  previous: AgentModelCatalogEntry | undefined
): AgentModelCatalogEntry['startupFallback'] {
  const waiting =
    previous && !state.dueEntries.has(previous.fingerprint) ? previous.startupFallback : undefined
  if (!waiting) {
    return { retryAt: state.now() + AGENT_MODEL_CATALOG_FAILURE_TTL_MS }
  }
  // A different model's effort probe can finish after the deadline without using the retry.
  return waiting.retryAt !== undefined && (state.startedAt ?? state.now()) >= waiting.retryAt
    ? { restarted: waiting.restarted }
    : waiting
}

function keepStandingFallback(
  state: AgentModelCatalogSuccessState,
  standing: AgentModelCatalogEntry,
  success: AgentModelCatalogSuccess,
  { settled, startupFallback }: AgentModelListingReading
): boolean {
  const { agent, fingerprint } = standing
  if (independentAgentModelCatalog(agent)) {
    return !settled || standing.discovered?.complete === true
  }
  if (standing.inputStamp && standing.inputStamp !== state.inputStampFor(fingerprint)) {
    return !settled
  }
  if (settled) {
    if (!isPersistedAgentModelCatalogEntryFresh(standing, state.now(), state.persistenceTtlMs)) {
      return false
    }
    // A second provisional list can add models, but cannot disprove a verified choice.
    if (standing.startupFallback && success.models.length > standing.models.length) {
      const reported = new Set(success.models.map((row) => row.id))
      if (standing.models.every((row) => reported.has(row.id))) {
        return false
      }
    }
  }
  const models = standing.models.some((row) => row.effortsKnown === false)
    ? fillUnknownModelEfforts(standing.models, success.models)
    : standing.models
  if (settled || models.some((row, index) => row !== standing.models[index])) {
    state.entries.set(fingerprint, {
      ...standing,
      ...(settled && { startupFallback }),
      models
    })
  }
  return true
}

/** A finished check that could not read the account proves nothing more about it. */
function withdrawProof(state: AgentModelCatalogSuccessState, fingerprint: string): void {
  const held = state.entries.get(fingerprint)
  if (held?.proof) {
    const entry = { ...held, proof: undefined }
    state.entries.set(fingerprint, entry)
    state.persistence?.save(() => [...state.entries.values()], [entry])
  }
}

function writeAgentModelCatalogSuccess(
  state: AgentModelCatalogSuccessState,
  fingerprint: string,
  agent: string,
  success: AgentModelCatalogSuccess,
  source: AgentModelCatalogSource,
  settled = true,
  accountKnown = settled,
  unchanged = false
): AgentModelCatalogEntry | null {
  if (settled && !accountKnown) {
    withdrawProof(state, fingerprint)
  }
  const previous = state.entries.get(fingerprint)
  const standing = state.retiredObservations.has(fingerprint) ? undefined : previous
  const independent = independentAgentModelCatalog(agent)
  // A half-finished check says nothing about the saved list; only one that read the account
  // changes its verdict, never its doubts.
  const halfFinished =
    agent === 'claude' &&
    source === 'discovery' &&
    success.complete !== true &&
    standing?.discovered?.complete === true
  const fallback = source === 'discovery' && success.offlineFallback === true
  const reading = {
    startupFallback:
      settled && fallback && agent === 'dsh' ? dshStartupFallback(state, standing) : undefined,
    agent,
    settled,
    accountKnown,
    halfFinished,
    offlineFallback: settled && fallback
  }
  if (fallback && standing && keepStandingFallback(state, standing, success, reading)) {
    settleAgentModelDiscovery(state, fingerprint, success, reading)
    return null
  }
  if (halfFinished && settled && standing.unavailable) {
    state.dueEntries.add(fingerprint)
  }
  if (halfFinished && (!settled || !accountKnown)) {
    if (settled) {
      state.efforts.catalogAttempted(fingerprint, agent, false)
    }
    return null
  }
  const observed =
    (unchanged && !halfFinished ? previous : undefined) ??
    createAgentModelCatalogEntryFactory(state.entries, state.retiredObservations, state.now)(
      fingerprint,
      agent,
      success,
      source,
      accountKnown
    )
  if (!observed) {
    if (settled && source === 'discovery' && independent) {
      state.failures.probeFailed(fingerprint, agent, new Error('agent listed no models'))
    }
    return null
  }
  const factsChanged = agentModelCatalogFactsChanged(previous, observed)
  const stamp = state.inputStampFor(fingerprint) ?? undefined
  const now = state.now()
  const entry =
    source === 'live'
      ? withAgentModelCatalogVerification(observed, previous?.inputStamp, previous?.verifiedAt)
      : verifiedDiscoveryEntry(observed, success, reading, {
          previous,
          factsChanged,
          stamp,
          now,
          ttlMs: state.persistenceTtlMs
        })
  state.retiredObservations.delete(fingerprint)
  state.entries.delete(fingerprint)
  state.entries.set(fingerprint, entry)
  if (source === 'discovery') {
    settleAgentModelDiscovery(state, fingerprint, success, reading)
  }
  const sizeBeforeEvict = state.entries.size
  state.evict()
  const evicted = state.entries.size < sizeBeforeEvict
  if (
    previous !== entry &&
    (factsChanged ||
      JSON.stringify(previous?.proof) !== JSON.stringify(entry.proof) ||
      previous?.inputStamp !== entry.inputStamp ||
      previous?.verifiedAt !== entry.verifiedAt ||
      previous?.startupFallback !== entry.startupFallback)
  ) {
    state.persistence?.save(() => [...state.entries.values()], evicted ? undefined : [entry])
  }
  return halfFinished ? null : entry
}

export function recordAgentModelCatalogConfiguredDefault(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    persistence: AgentModelCatalogPersistence | null
    notify: (fingerprint: string) => void
    now: () => number
  },
  fingerprint: string,
  choice: AgentModelCatalogConfiguredChoice | null,
  source?: AgentModelCatalogEntry['live']
): void {
  const previous = state.entries.get(fingerprint)
  const entry = previous && entryWithConfiguredDefault(previous, choice, state.now(), source)
  if (!previous || !entry) {
    return
  }
  state.entries.set(fingerprint, entry)
  if (agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(entry)) {
    state.persistence?.save(() => [...state.entries.values()], [entry])
  }
  state.notify(fingerprint)
}

export function createAgentModelCatalogSuccessWriter(
  readState: () => Parameters<typeof writeAgentModelCatalogSuccess>[0]
) {
  return (
    ...args: Parameters<typeof writeAgentModelCatalogSuccess> extends [unknown, ...infer Rest]
      ? Rest
      : never
  ) => writeAgentModelCatalogSuccess(readState(), ...args)
}
