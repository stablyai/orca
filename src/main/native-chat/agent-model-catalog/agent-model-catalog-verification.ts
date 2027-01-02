import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  expiresAgentModelListing,
  independentAgentModelCatalog
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import {
  AgentModelCatalogListingDeferredError,
  type AgentModelCatalogFailures
} from './agent-model-catalog-failures'
import { withAgentModelCatalogVerification } from './agent-model-catalog-hydration'
import type { AgentModelCatalogPersistence } from './agent-model-catalog-persistence'

/** These recheck on the host without adding a manual relist to the picker. */
function expiresOnHostOnly(agent: string): boolean {
  return agent === 'hermes' || agent === 'kilo' || agent === 'mimo-code'
}

export function agentModelListingExpired(entry: AgentModelCatalogEntry, now: number): boolean {
  if (
    !entry.discovered ||
    !(expiresOnHostOnly(entry.agent) || expiresAgentModelListing(entry.agent))
  ) {
    return false
  }
  const age = now - (entry.verifiedAt ?? entry.discovered.at)
  return age < 0 || age >= EXPIRING_AGENT_MODEL_LISTING_TTL_MS
}

/** Due for a reason that puts the listing itself in doubt, unlike its age. */
function agentModelCatalogEntryIsDoubted(
  entry: AgentModelCatalogEntry,
  due: boolean,
  now: number
): boolean {
  return (
    due ||
    !!entry.hermesRetention?.restored ||
    !entry.discovered ||
    now >= (entry.seen?.relistAfter ?? Infinity)
  )
}

export function agentModelCatalogEntryIsStale(
  entry: AgentModelCatalogEntry,
  due: boolean,
  now: number
): boolean {
  return agentModelCatalogEntryIsDoubted(entry, due, now) || agentModelListingExpired(entry, now)
}

/** The last finished listing still stands; its age alone only makes it due to list again. */
export function agentModelCatalogEntryIsVerified(
  state: { dueEntries: ReadonlySet<string>; failures: AgentModelCatalogFailures },
  entry: AgentModelCatalogEntry,
  now: number
): boolean {
  return (
    !agentModelCatalogEntryIsDoubted(entry, state.dueEntries.has(entry.fingerprint), now) &&
    !entry.unavailable &&
    (!independentAgentModelCatalog(entry.agent) || entry.discovered?.complete === true) &&
    !state.failures.get(entry.fingerprint)?.unavailable
  )
}

export function recordAgentModelCatalogProbeFailure(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    failures: AgentModelCatalogFailures
    persistence: AgentModelCatalogPersistence | null
  },
  fingerprint: string,
  agent: string,
  error: unknown
): void {
  state.failures.probeFailed(fingerprint, agent, error)
  if (state.failures.get(fingerprint)?.unavailable) {
    invalidateAgentModelCatalogVerification(state, fingerprint)
  }
}

export function recordAgentModelCatalogListingFailure(
  state: Parameters<typeof recordAgentModelCatalogProbeFailure>[0] & {
    dueEntries: Set<string>
    partialAttempts: Map<string, { agent: string; at: number }>
    now: () => number
  },
  fingerprint: string,
  agent: string,
  error: unknown
): void {
  const onlyExpired = (): boolean => {
    const entry = state.entries.get(fingerprint)
    const now = state.now()
    return (
      entry !== undefined &&
      agentModelListingExpired(entry, now) &&
      agentModelCatalogEntryIsVerified(state, entry, now)
    )
  }
  // Age alone would ask again on every read, so it waits out a failure's hold.
  if (error instanceof AgentModelCatalogListingDeferredError && !onlyExpired()) {
    return
  }
  // Recording unavailability invalidates verification, hiding an age-only refresh.
  const hermes = agent === 'hermes' ? state.entries.get(fingerprint) : undefined
  const holdHermesRetry =
    hermes && (onlyExpired() || (hermes.hermesRetention && !state.dueEntries.has(fingerprint)))
  const hostOnlyExpired = expiresOnHostOnly(agent) && onlyExpired()
  state.partialAttempts.delete(fingerprint)
  recordAgentModelCatalogProbeFailure(state, fingerprint, agent, error)
  const failure = state.failures.get(fingerprint)
  if (holdHermesRetry) {
    if (failure) {
      failure.holdMs = EXPIRING_AGENT_MODEL_LISTING_TTL_MS
      if (failure.unavailable) {
        const unverified = state.entries.get(fingerprint)
        const retry =
          hermes.hermesRetention ??
          (hermes.inputStamp && { stamp: hermes.inputStamp, at: hermes.fetchedAt })
        if (unverified && retry) {
          state.entries.set(
            fingerprint,
            carryHermesRetry(hermes, unverified, { ...retry, recovery: true })
          )
        }
      }
    }
  } else if (state.entries.has(fingerprint) && !onlyExpired()) {
    state.dueEntries.add(fingerprint)
  } else if (hostOnlyExpired && failure) {
    failure.holdMs = EXPIRING_AGENT_MODEL_LISTING_TTL_MS
  }
}

export function invalidateAgentModelCatalogVerification(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    persistence: AgentModelCatalogPersistence | null
  },
  fingerprint: string
): void {
  const entry = state.entries.get(fingerprint)
  if (entry?.inputStamp) {
    const unverified = withAgentModelCatalogVerification(entry)
    state.entries.set(fingerprint, unverified)
    state.persistence?.save(() => [...state.entries.values()], [unverified])
  }
}

/** A half-finished Claude check holds off the next one for 15 minutes; other agents wait for a change. */
export function claudePartialAttemptHeld(
  attempts: Map<string, { agent: string; at: number }>,
  fingerprint: string,
  now: number
): boolean {
  const attempt = attempts.get(fingerprint)
  if (attempt?.agent === 'claude') {
    const age = now - attempt.at
    if (age >= 0 && age < EXPIRING_AGENT_MODEL_LISTING_TTL_MS) {
      return true
    }
    attempts.delete(fingerprint)
  }
  return false
}

export function carryHermesRetry(
  previous: AgentModelCatalogEntry | undefined,
  rebuilt: AgentModelCatalogEntry,
  retained?: AgentModelCatalogEntry['hermesRetention']
): AgentModelCatalogEntry {
  const retry =
    retained ??
    (previous?.discovered === rebuilt.discovered ? previous?.hermesRetention : undefined)
  return retry ? { ...rebuilt, hermesRetention: retry } : rebuilt
}
