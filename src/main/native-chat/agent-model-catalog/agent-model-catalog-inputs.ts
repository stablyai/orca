import {
  agentModelCatalogEntry,
  entryWithConfiguredDefault,
  type AgentModelCatalogConfiguredChoice,
  type AgentModelCatalogEntry
} from './agent-model-catalog-entry'
import {
  agentModelCatalogListingKey,
  serializedAgentModelCatalogListing
} from './agent-model-catalog-listing-key'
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

export class AgentModelCatalogInputs {
  private readonly inputStamps = new Map<string, string | null>()
  private readonly lastConcreteStamps = new Map<string, string>()
  private readonly changedRevisions = new Map<string, number>()
  private readonly observationGenerations = new Map<string, number>()
  private nextRevision = 0
  private nextObservationGeneration = 0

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
    return this.inputStamps.get(fingerprint)
  }

  inputRevision(): number {
    return this.nextRevision
  }

  beginObservation(): number {
    return ++this.nextObservationGeneration
  }

  private setObservedStamp(fingerprint: string, stamp: string | null): void {
    this.inputStamps.delete(fingerprint)
    this.inputStamps.set(fingerprint, stamp)
    if (this.inputStamps.size > this.state.cap) {
      this.inputStamps.delete(this.inputStamps.keys().next().value!)
    }
  }

  private pruneMapOutsideEntries(map: Map<string, unknown>): void {
    if (map.size <= this.state.cap) {
      return
    }
    let nonEntryCount = 0
    for (const key of map.keys()) {
      if (!this.state.entries.has(key)) {
        nonEntryCount += 1
      }
    }
    if (nonEntryCount <= this.state.cap) {
      return
    }
    for (const key of map.keys()) {
      if (nonEntryCount <= this.state.cap) {
        break
      }
      if (!this.state.entries.has(key)) {
        map.delete(key)
        nonEntryCount -= 1
      }
    }
  }

  private setLastConcreteStamp(fingerprint: string, stamp: string): void {
    this.lastConcreteStamps.delete(fingerprint)
    this.lastConcreteStamps.set(fingerprint, stamp)
    this.pruneMapOutsideEntries(this.lastConcreteStamps)
  }

  private recordConcreteChange(fingerprint: string): void {
    const revision = ++this.nextRevision
    this.changedRevisions.delete(fingerprint)
    this.changedRevisions.set(fingerprint, revision)
    this.pruneMapOutsideEntries(this.changedRevisions)
  }

  noteInputChange(fingerprint: string): void {
    this.recordConcreteChange(fingerprint)
  }

  /** Hydrate a persisted stamp without triggering scope expiration or overwriting a null observation. */
  hydrateStamp(fingerprint: string, stamp: string, seedObserved = true): void {
    const existing = this.inputStamps.get(fingerprint)
    if (seedObserved && existing === undefined) {
      this.setObservedStamp(fingerprint, stamp)
    }
    if (!this.lastConcreteStamps.has(fingerprint)) {
      this.setLastConcreteStamp(fingerprint, stamp)
    }
  }

  observeInputs(fingerprint: string, stamp: string | undefined, generation?: number): boolean {
    const currentGeneration = this.observationGenerations.get(fingerprint) ?? 0
    if (generation !== undefined && generation < currentGeneration) {
      return false
    }
    const appliedGeneration =
      generation !== undefined ? generation : ++this.nextObservationGeneration
    this.observationGenerations.delete(fingerprint)
    this.observationGenerations.set(fingerprint, appliedGeneration)
    this.pruneMapOutsideEntries(this.observationGenerations)
    const previousStamp = this.inputStamps.get(fingerprint)
    const observed = stamp ?? null
    const entry = this.state.entries.get(fingerprint)
    const configuredStamp = entry?.configured?.inputStamp ?? entry?.inputStamp
    const priorStamp = this.lastConcreteStamps.get(fingerprint) ?? configuredStamp
    const concreteChanged = observed !== null && priorStamp !== undefined && priorStamp !== observed
    const configuredMismatch =
      observed !== null &&
      entry?.configured != null &&
      configuredStamp !== undefined &&
      configuredStamp !== observed
    const lastConcrete = observed ?? priorStamp
    this.setObservedStamp(fingerprint, observed)
    if (lastConcrete !== undefined) {
      this.setLastConcreteStamp(fingerprint, lastConcrete)
    }
    if (concreteChanged) {
      this.recordConcreteChange(fingerprint)
    }
    if (configuredMismatch) {
      this.state.entries.set(fingerprint, withoutAgentModelCatalogConfiguredDefault(entry))
      this.state.invalidateVerification(fingerprint, true)
    } else if (
      observed !== null &&
      entry?.configured &&
      entry.configured.inputStamp === undefined
    ) {
      const stamped = { ...entry, configured: { ...entry.configured, inputStamp: observed } }
      this.state.entries.set(fingerprint, stamped)
      this.state.saveEntry(stamped)
    }
    const stampChanged =
      previousStamp !== observed &&
      (previousStamp !== undefined || (entry !== undefined && entry.inputStamp !== observed))
    if (stampChanged || configuredMismatch) {
      this.expireScope(fingerprint)
    }
    return true
  }

  recordConfiguredDefault(
    fingerprint: string,
    choice: AgentModelCatalogConfiguredChoice | null,
    source?: AgentModelCatalogEntry['live'],
    expectedInputRevision?: number
  ): void {
    const changedAt = this.changedRevisions.get(fingerprint) ?? 0
    if (expectedInputRevision !== undefined && changedAt > expectedInputRevision) {
      return
    }
    const previous = this.state.entries.get(fingerprint)
    if (!previous) {
      return
    }
    const configuredInputStamp =
      this.lastConcreteStamps.get(fingerprint) ??
      previous.inputStamp ??
      previous.configured?.inputStamp
    const raw = entryWithConfiguredDefault(previous, choice, this.state.now(), source)
    const candidate =
      raw ??
      (previous.configured &&
      configuredInputStamp !== undefined &&
      previous.configured.inputStamp !== configuredInputStamp
        ? previous
        : null)
    if (!candidate) {
      return
    }
    const entry =
      candidate.configured &&
      configuredInputStamp !== undefined &&
      candidate.configured.inputStamp !== configuredInputStamp
        ? {
            ...candidate,
            configured: { ...candidate.configured, inputStamp: configuredInputStamp }
          }
        : candidate
    this.state.entries.set(fingerprint, entry)
    if (
      agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(entry) ||
      previous.configured?.inputStamp !== entry.configured?.inputStamp
    ) {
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
