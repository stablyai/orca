import {
  agentModelCatalogEntry,
  agentModelCatalogListingKey,
  entryWithConfiguredDefault,
  serializedAgentModelCatalogListing,
  type AgentModelCatalogConfiguredChoice,
  type AgentModelCatalogEntry
} from './agent-model-catalog-entry'
import type { AgentModelCatalogFailures } from './agent-model-catalog-failures'
import type { AgentModelCatalogListingWaiters } from './agent-model-catalog-listing-waiters'
import { retireAgentModelCatalogListing, type InFlightListing } from './agent-model-catalog-lister'
import { withSeenRows } from './agent-model-catalog-seen-rows'

/** Rebuilds an entry without its configured default while keeping listings, seen rows, and metadata. */
export function withoutAgentModelCatalogConfiguredDefault(
  entry: AgentModelCatalogEntry
): AgentModelCatalogEntry {
  if (entry.configured === null) {
    return entry
  }
  const rebuilt = agentModelCatalogEntry(
    entry.agent,
    entry.fingerprint,
    serializedAgentModelCatalogListing(entry.discovered),
    serializedAgentModelCatalogListing(entry.live),
    null,
    entry.inputStamp,
    entry.unavailable,
    entry.verifiedAt
  )
  return withSeenRows(rebuilt, entry.seen) ?? entry
}

type ObservedInputStamp = {
  current: string | null
  lastConcrete?: string
}

export class AgentModelCatalogInputs {
  private readonly inputStamps = new Map<string, ObservedInputStamp>()
  private readonly changedRevisions = new Map<string, number>()
  private nextRevision = 0
  private evictedChangeRevision = 0

  constructor(
    private readonly state: {
      entries: Map<string, AgentModelCatalogEntry>
      refreshes: Map<string, InFlightListing>
      dueEntries: Set<string>
      failures: AgentModelCatalogFailures
      partialAttempts: Map<string, { agent: string; at: number }>
      listingWaiters: AgentModelCatalogListingWaiters
      agents: () => Iterable<string>
      retireAgent: (agent: string) => void
      invalidateVerification: (fingerprint: string, forceSave?: boolean) => void
      now: () => number
      saveEntry: (entry: AgentModelCatalogEntry) => void
      cap: number
    }
  ) {}

  stampFor(fingerprint: string): string | null | undefined {
    return this.inputStamps.get(fingerprint)?.current
  }

  inputRevision(): number {
    return this.nextRevision
  }

  private setObservedStamp(fingerprint: string, stamp: ObservedInputStamp): void {
    this.inputStamps.delete(fingerprint)
    this.inputStamps.set(fingerprint, stamp)
    if (this.inputStamps.size > this.state.cap) {
      this.inputStamps.delete(this.inputStamps.keys().next().value!)
    }
  }

  private recordConcreteChange(fingerprint: string): void {
    const revision = ++this.nextRevision
    this.changedRevisions.delete(fingerprint)
    this.changedRevisions.set(fingerprint, revision)
    if (this.changedRevisions.size > this.state.cap) {
      const oldest = this.changedRevisions.entries().next().value
      if (oldest) {
        this.changedRevisions.delete(oldest[0])
        this.evictedChangeRevision = Math.max(this.evictedChangeRevision, oldest[1])
      }
    }
  }

  noteInputChange(fingerprint: string): void {
    this.recordConcreteChange(fingerprint)
  }

  /** Hydrate a persisted stamp without triggering scope expiration or overwriting a null observation. */
  hydrateStamp(fingerprint: string, stamp: string): void {
    const existing = this.inputStamps.get(fingerprint)
    if (existing === undefined) {
      this.setObservedStamp(fingerprint, { current: stamp, lastConcrete: stamp })
    } else if (existing.current === null && existing.lastConcrete === undefined) {
      this.setObservedStamp(fingerprint, { current: null, lastConcrete: stamp })
    }
  }

  observeInputs(fingerprint: string, stamp: string | undefined): void {
    const previous = this.inputStamps.get(fingerprint)
    const previousStamp = previous?.current
    const observed = stamp ?? null
    const entry = this.state.entries.get(fingerprint)
    const priorStamp = previous?.lastConcrete ?? entry?.inputStamp
    const concreteChanged = observed !== null && priorStamp !== undefined && priorStamp !== observed
    const lastConcrete = observed ?? priorStamp
    this.setObservedStamp(fingerprint, {
      current: observed,
      ...(lastConcrete !== undefined ? { lastConcrete } : {})
    })
    if (concreteChanged) {
      this.recordConcreteChange(fingerprint)
    }
    const stampChanged =
      previousStamp !== observed &&
      (previousStamp !== undefined || (entry !== undefined && entry.inputStamp !== observed))
    if (stampChanged) {
      if (concreteChanged && entry !== undefined && entry.configured !== null) {
        this.state.entries.set(fingerprint, withoutAgentModelCatalogConfiguredDefault(entry))
        this.state.invalidateVerification(fingerprint, true)
      }
      this.expireScope(fingerprint)
    }
  }

  recordConfiguredDefault(
    fingerprint: string,
    choice: AgentModelCatalogConfiguredChoice | null,
    source?: AgentModelCatalogEntry['live'],
    expectedInputRevision?: number
  ): void {
    const changedAt = this.changedRevisions.get(fingerprint) ?? this.evictedChangeRevision
    if (expectedInputRevision !== undefined && changedAt > expectedInputRevision) {
      return
    }
    const previous = this.state.entries.get(fingerprint)
    const entry = previous && entryWithConfiguredDefault(previous, choice, this.state.now(), source)
    if (!previous || !entry) {
      return
    }
    this.state.entries.set(fingerprint, entry)
    if (agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(entry)) {
      this.state.saveEntry(entry)
    }
    this.state.listingWaiters.notify(fingerprint)
  }

  expireScope(fingerprint: string): void {
    const flight = this.state.refreshes.get(fingerprint)
    if (flight) {
      retireAgentModelCatalogListing(
        this.state.refreshes,
        this.state.listingWaiters,
        fingerprint,
        flight
      )
    }
    if (this.state.entries.has(fingerprint)) {
      this.state.dueEntries.add(fingerprint)
    }
    this.state.failures.expire(fingerprint)
    this.state.partialAttempts.delete(fingerprint)
    const prefix = `${JSON.stringify([fingerprint]).slice(0, -1)},`
    for (const key of this.state.partialAttempts.keys()) {
      if (key.startsWith(prefix)) {
        this.state.partialAttempts.delete(key)
      }
    }
  }

  relistScope(fingerprint: string): void {
    if (!this.state.refreshes.get(fingerprint)?.current()) {
      this.expireScope(fingerprint)
    }
  }

  /** With `before`, the listings running at the switch: one started after it is the new account's. */
  forgetSeenRows(fingerprints: readonly string[], before?: ReadonlySet<InFlightListing>): void {
    for (const fingerprint of fingerprints) {
      const entry = this.state.entries.get(fingerprint)
      if (entry) {
        const { agent, discovered, live, configured, inputStamp, unavailable, verifiedAt } = entry
        const unseen = agentModelCatalogEntry(
          agent,
          fingerprint,
          discovered,
          live,
          configured,
          inputStamp,
          unavailable,
          verifiedAt
        )
        if (unseen) {
          this.state.entries.set(fingerprint, unseen)
        }
      }
      // Also a first listing still running under the previous login: what it finds is dropped.
      const flight = this.state.refreshes.get(fingerprint)
      if (!before || !flight || before.has(flight)) {
        this.expireScope(fingerprint)
        this.state.invalidateVerification(fingerprint)
        this.state.failures.clearUnavailable(fingerprint, 'notSignedIn')
      }
    }
  }

  refreshInputs(userInitiated: boolean): void {
    for (const agent of this.state.agents()) {
      this.state.failures.expireAgent(agent)
    }
    if (userInitiated) {
      this.expireScopes()
    }
  }

  expireScopes(agent?: string): void {
    if (agent) {
      this.state.retireAgent(agent)
    }
    const scopes = new Set([
      ...[...this.state.entries.values()]
        .filter((entry) => !agent || entry.agent === agent)
        .map((entry) => entry.fingerprint),
      ...[...this.state.refreshes]
        .filter(([, flight]) => !agent || flight.agent === agent)
        .map(([fingerprint]) => fingerprint)
    ])
    for (const fingerprint of scopes) {
      this.expireScope(fingerprint)
    }
  }
}
