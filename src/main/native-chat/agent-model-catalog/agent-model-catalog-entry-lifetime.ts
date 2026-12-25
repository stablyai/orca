import {
  isPersistedAgentModelCatalogEntryFresh,
  withAgentModelCatalogVerification
} from './agent-model-catalog-hydration'
import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  independentAgentModelCatalog
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { agentModelListingExpired } from './agent-model-catalog-verification'
import { seenAgentModelRows, seenRowsTiebreak, withSeenRows } from './agent-model-catalog-seen-rows'
import type { AgentModelCatalogFailures } from './agent-model-catalog-failures'
import type { AgentModelCatalogPersistence } from './agent-model-catalog-persistence'
import type { createAgentModelEffortDiscovery } from './agent-model-catalog-effort-discovery'
import {
  agentModelCatalogEntry,
  agentModelCatalogEntryWithSuccess,
  entryWithConfiguredDefault,
  type AgentModelCatalogConfiguredChoice,
  type AgentModelCatalogEntry,
  type AgentModelCatalogRow,
  type AgentModelCatalogSuccess,
  type AgentModelCatalogSource
} from './agent-model-catalog-entry'
import { agentModelCatalogListingKey } from './agent-model-catalog-listing-key'
import { newestModelList } from './agent-model-catalog-models'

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

/** A half-finished Claude check is retried after its normal 15 minutes; others wait for a change. */
export function partialAttemptHeld(
  state: { partialAttempts: Map<string, { agent: string; at: number }>; now: () => number },
  fingerprint: string,
  agent?: string
): boolean {
  const attempt = state.partialAttempts.get(fingerprint)
  const age = attempt?.agent === 'claude' ? state.now() - attempt.at : 0
  const recent = age >= 0 && age < EXPIRING_AGENT_MODEL_LISTING_TTL_MS
  return !!attempt && recent && (!agent || attempt.agent === agent)
}

export function agentModelCatalogLaunchAgents(
  revisions: ReadonlyMap<string, number>,
  entries: ReadonlyMap<string, AgentModelCatalogEntry>
): Set<string> {
  return new Set([...revisions.keys(), ...[...entries.values()].map((entry) => entry.agent)])
}

/** Unknown parts prove no change, and a missing environment is itself what signs Claude out. */
function sameSignedInSetup(
  entry: AgentModelCatalogEntry | undefined,
  { setup = {} }: AgentModelCatalogSuccess,
  ignored?: 'env'
): boolean {
  const then = entry?.discovered?.signedIn?.setup
  const parts = Object.entries(setup)
  return !!then && parts.every(([part, digest]) => then[part] === digest || part === ignored)
}

/** Signed out, Claude lists only what needs no login, so the last signed-in rows stay beside it. */
function signedOutEntry(
  { agent, fingerprint, discovered, configured }: AgentModelCatalogEntry,
  success: AgentModelCatalogSuccess,
  at: number
): AgentModelCatalogEntry | null {
  const rows = new Map<string, AgentModelCatalogRow>()
  for (const row of discovered?.models.slice(0, discovered.signedIn?.rows) ?? []) {
    rows.set(row.id, { ...row, remembered: true })
  }
  for (const row of success.models) {
    rows.set(row.id, { ...row, isDefault: rows.get(row.id)?.isDefault ?? false })
  }
  const listing = discovered && { ...discovered, models: [...rows.values()], at }
  return agentModelCatalogEntry(agent, fingerprint, listing, null, configured, undefined, true)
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
    const held = entries.get(fingerprint)
    // Updating Claude retires its entry too, but changes neither the account nor the gateway.
    const retired = retiredObservations.has(fingerprint) && !sameSignedInSetup(held, success)
    const previous = retired ? undefined : held
    // A later write is newer even within one millisecond, so an equally long probe replaces a chat's.
    const clock = now()
    const at = Math.max(clock, seenRowsTiebreak(agent, previous))
    const signedOut = success.complete && success.unavailable
    if (previous && signedOut && sameSignedInSetup(previous, success, 'env')) {
      return signedOutEntry(previous, success, at)
    }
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

const liveListWins = ({ discovered, live }: AgentModelCatalogEntry): boolean =>
  newestModelList(discovered, live) === live

function writeAgentModelCatalogSuccess(
  state: {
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
  },
  fingerprint: string,
  agent: string,
  success: AgentModelCatalogSuccess,
  source: AgentModelCatalogSource,
  settled = true,
  accountKnown = settled,
  unchanged = false
): AgentModelCatalogEntry | null {
  const entryFromSuccess = createAgentModelCatalogEntryFactory(
    state.entries,
    state.retiredObservations,
    state.now
  )
  const previous = state.entries.get(fingerprint)
  const offlineFallback = settled && source === 'discovery' && success.offlineFallback === true
  const recordOfflineFallback = (): void => {
    state.dueEntries.add(fingerprint)
    state.failures.probeFailed(
      fingerprint,
      agent,
      new Error('codex model listing fell back to bundled catalog')
    )
  }
  if (
    offlineFallback &&
    previous !== undefined &&
    !state.retiredObservations.has(fingerprint) &&
    (!independentAgentModelCatalog(agent) || previous.discovered?.complete === true)
  ) {
    if (independentAgentModelCatalog(agent)) {
      state.efforts.catalogAttempted(fingerprint, agent, true)
    }
    recordOfflineFallback()
    return null
  }
  const observed =
    (unchanged ? previous : undefined) ??
    entryFromSuccess(fingerprint, agent, success, source, accountKnown)
  if (!observed) {
    if (settled && source === 'discovery' && independentAgentModelCatalog(agent)) {
      state.failures.probeFailed(fingerprint, agent, new Error('agent listed no models'))
    }
    return null
  }
  const partialClaude = agent === 'claude' && success.complete === false
  const signedInKey = (from: AgentModelCatalogEntry) => JSON.stringify(from.discovered?.signedIn)
  const factsChanged =
    previous !== observed &&
    (!previous ||
      signedInKey(previous) !== signedInKey(observed) ||
      previous.unavailable !== observed.unavailable ||
      agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(observed) ||
      (observed.discovered?.listsEveryModel && liveListWins(previous) !== liveListWins(observed)))
  const stamp = state.inputStampFor(fingerprint) ?? undefined
  const now = state.now()
  let entry = observed
  if (source === 'live') {
    entry = withAgentModelCatalogVerification(observed, previous?.inputStamp, previous?.verifiedAt)
  } else {
    const keepPreviousVerification =
      !factsChanged &&
      previous?.inputStamp === stamp &&
      previous !== undefined &&
      !agentModelListingExpired(previous, now) &&
      isPersistedAgentModelCatalogEntryFresh(previous, now, state.persistenceTtlMs)
    const verified =
      settled &&
      accountKnown &&
      !offlineFallback &&
      success.canPersistVerification !== false &&
      !success.unavailable &&
      (independentAgentModelCatalog(agent) ? success.complete === true : success.complete !== false)
    if (verified && stamp !== undefined) {
      // Renew against the last admitted save, not the latest in-memory listing.
      const last = keepPreviousVerification ? previous?.verifiedAt : undefined
      const verifiedAt = last !== undefined && now - last < state.persistenceTtlMs / 2 ? last : now
      entry = withAgentModelCatalogVerification(observed, stamp, verifiedAt)
    } else if (!settled && observed === previous) {
      // Progress that changed nothing (an expired list mid re-list) must not wake its waiters.
      entry = observed
    } else if (!settled && keepPreviousVerification) {
      entry = withAgentModelCatalogVerification(observed, stamp, previous?.verifiedAt)
    } else {
      entry = withAgentModelCatalogVerification(observed)
    }
  }
  state.retiredObservations.delete(fingerprint)
  state.entries.delete(fingerprint)
  state.entries.set(fingerprint, entry)
  // Live listings cannot clear discovery failures or account-unavailability verdicts.
  if (source === 'discovery') {
    if (offlineFallback) {
      recordOfflineFallback()
    } else {
      if (settled && !partialClaude) {
        state.dueEntries.delete(fingerprint)
      }
      if ((settled && accountKnown && !partialClaude) || success.unavailable) {
        state.failures.listed(fingerprint, agent, success.origin, success.unavailable)
      }
    }
  }
  if (settled && source === 'discovery' && independentAgentModelCatalog(agent)) {
    state.efforts.catalogAttempted(fingerprint, agent, offlineFallback || success.complete === true)
  }
  const sizeBeforeEvict = state.entries.size
  state.evict()
  const evicted = state.entries.size < sizeBeforeEvict
  if (
    previous !== entry &&
    (factsChanged ||
      previous?.inputStamp !== entry.inputStamp ||
      previous?.verifiedAt !== entry.verifiedAt)
  ) {
    state.persistence?.save(() => [...state.entries.values()], evicted ? undefined : [entry])
  }
  return entry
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
