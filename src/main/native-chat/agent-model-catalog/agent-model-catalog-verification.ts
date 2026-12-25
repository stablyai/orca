import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  expiresAgentModelListing,
  independentAgentModelCatalog
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogEntry, AgentModelCatalogSuccess } from './agent-model-catalog-entry'
import {
  AgentModelCatalogListingDeferredError,
  type AgentModelCatalogFailures
} from './agent-model-catalog-failures'
import { withAgentModelCatalogVerification } from './agent-model-catalog-hydration'
import type { AgentModelCatalogPersistence } from './agent-model-catalog-persistence'

export function agentModelListingExpired(entry: AgentModelCatalogEntry, now: number): boolean {
  if (!expiresAgentModelListing(entry.agent) || !entry.discovered) {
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
  return due || !entry.discovered || now >= (entry.seen?.relistAfter ?? Infinity)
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
  state.partialAttempts.delete(fingerprint)
  recordAgentModelCatalogProbeFailure(state, fingerprint, agent, error)
  if (state.entries.has(fingerprint) && !onlyExpired()) {
    state.dueEntries.add(fingerprint)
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

/** Signed out, Claude lists only what needs no login, which is no reason to drop the rest. */
export function signedOutClaudeAddsNothing(
  previous: AgentModelCatalogEntry,
  success: AgentModelCatalogSuccess
): boolean {
  if (previous.agent !== 'claude' || !success.unavailable || previous.inputStamp === undefined) {
    return false
  }
  const listed = new Set(previous.discovered?.models.map(({ id }) => id))
  return success.models.every(({ id }) => listed.has(id))
}

/** The next Claude check may be another account's, so it replaces these lists even signed out. */
export function forgetSignedInClaudeLists(
  state: Parameters<typeof invalidateAgentModelCatalogVerification>[0],
  retired: string
): void {
  for (const { agent, fingerprint } of state.entries.values()) {
    if (agent === 'claude' && agent === retired) {
      invalidateAgentModelCatalogVerification(state, fingerprint)
    }
  }
}

/** A half-finished Claude check holds off the next one for 15 minutes; other agents wait for a change. */
export function claudePartialAttemptHeld(
  attempts: Map<string, { agent: string; at: number }>,
  fingerprint: string,
  now: number
): boolean {
  const attempt = attempts.get(fingerprint)
  if (attempt?.agent !== 'claude') {
    return false
  }
  const age = now - attempt.at
  const held = age >= 0 && age < EXPIRING_AGENT_MODEL_LISTING_TTL_MS
  if (!held) {
    attempts.delete(fingerprint)
  }
  return held
}
