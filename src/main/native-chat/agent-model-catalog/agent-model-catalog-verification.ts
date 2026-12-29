import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  expiresAgentModelListing,
  independentAgentModelCatalog
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogEntry, AgentModelCatalogSuccess } from './agent-model-catalog-entry'
import { newestModelList } from './agent-model-catalog-models'
import {
  AgentModelCatalogListingDeferredError,
  type AgentModelCatalogFailures
} from './agent-model-catalog-failures'
import { withAgentModelCatalogVerification } from './agent-model-catalog-hydration'
import type { AgentModelCatalogPersistence } from './agent-model-catalog-persistence'

export function agentModelListingExpired(entry: AgentModelCatalogEntry, now: number): boolean {
  // Hermes rechecks on the host without adding a manual relist to the picker.
  if (!entry.discovered || (entry.agent !== 'hermes' && !expiresAgentModelListing(entry.agent))) {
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
  // Recording unavailability invalidates verification, hiding an age-only refresh.
  const hermes = agent === 'hermes' ? state.entries.get(fingerprint) : undefined
  const holdHermesRetry =
    hermes && (onlyExpired() || (hermes.hermesRetentionStamp && !state.dueEntries.has(fingerprint)))
  state.partialAttempts.delete(fingerprint)
  recordAgentModelCatalogProbeFailure(state, fingerprint, agent, error)
  if (holdHermesRetry) {
    const failure = state.failures.get(fingerprint)
    if (failure) {
      failure.holdMs = EXPIRING_AGENT_MODEL_LISTING_TTL_MS
      if (failure.unavailable && hermes.inputStamp) {
        const unverified = state.entries.get(fingerprint)
        if (unverified) {
          state.entries.set(fingerprint, { ...unverified, hermesRetentionStamp: hermes.inputStamp })
        }
      }
    }
  } else if (state.entries.has(fingerprint) && !onlyExpired()) {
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

export function retainHermesModels(
  standing: AgentModelCatalogEntry,
  success: AgentModelCatalogSuccess,
  inputStamp: string | null | undefined,
  now: number
): AgentModelCatalogSuccess {
  const { discovered, live, hermesRetentionStamp } = standing
  const stamp = standing.inputStamp ?? hermesRetentionStamp
  if (
    !discovered ||
    standing.unavailable ||
    !stamp ||
    stamp !== inputStamp ||
    success.unavailable ||
    success.offlineFallback ||
    !agentModelListingExpired(standing, now)
  ) {
    return success
  }
  const newest = newestModelList(discovered, live) ?? discovered
  const prior = new Map(newest.models.map((model) => [model.id, model]))
  if (hermesRetentionStamp && newest !== discovered) {
    for (const model of discovered.models) {
      if (!prior.has(model.id)) {
        prior.set(model.id, model)
      }
    }
  }
  if (success.models.length >= prior.size) {
    return success
  }
  for (const model of success.models) {
    prior.delete(model.id)
  }
  const missing = Array.from(prior.values(), (model) => ({ ...model, isDefault: false }))
  return { ...success, models: [...success.models, ...missing], canPersistVerification: false }
}

export function carryHermesRetry(
  previous: AgentModelCatalogEntry | undefined,
  rebuilt: AgentModelCatalogEntry,
  retained = false
): AgentModelCatalogEntry {
  if (!previous || (!retained && previous.discovered !== rebuilt.discovered)) {
    return rebuilt
  }
  const stamp = previous.hermesRetentionStamp ?? (retained ? previous.inputStamp : undefined)
  return stamp ? { ...rebuilt, hermesRetentionStamp: stamp } : rebuilt
}
