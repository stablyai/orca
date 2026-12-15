import { AgentModelCatalogInputs } from './agent-model-catalog-inputs'
import { createAgentModelEffortDiscovery } from './agent-model-catalog-effort-discovery'
import { createAgentModelCatalogFences } from './agent-model-catalog-fences'
import {
  evictAgentModelCatalogEntries,
  invalidateAgentModelCatalogVerification,
  recordAgentModelCatalogConfiguredDefault,
  recordAgentModelCatalogProbeFailure,
  createAgentModelCatalogSuccessWriter,
  retireAgentModelCatalogObservations,
  agentModelCatalogLaunchAgents,
  agentModelCatalogEntryIsStale,
  agentModelCatalogDefaultVerified
} from './agent-model-catalog-entry-lifetime'
import {
  AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS,
  hydratePersistedAgentModelCatalogEntries
} from './agent-model-catalog-hydration'
import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
export type { AgentModelCatalogProbe } from './agent-model-catalog-discovery'
import type { AgentModelCatalogPersistence } from './agent-model-catalog-persistence'
import type {
  AgentModelCatalogConfiguredChoice,
  AgentModelCatalogEntry,
  AgentModelCatalogSource,
  AgentModelCatalogSuccess
} from './agent-model-catalog-entry'

export type {
  AgentModelCatalogEntry,
  AgentModelCatalogListing,
  AgentModelCatalogLiveListing,
  AgentModelCatalogSource,
  AgentModelCatalogSuccess
} from './agent-model-catalog-entry'
export { withLiveCatalogListing } from './agent-model-catalog-entry'
import {
  AgentModelCatalogFailures,
  type AgentModelCatalogFailure
} from './agent-model-catalog-failures'
import { AgentModelCatalogListingWaiters } from './agent-model-catalog-listing-waiters'

export { AGENT_MODEL_CATALOG_FAILURE_TTL_MS } from './agent-model-catalog-failures'
export { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from './agent-model-catalog-listing-waiters'
export { AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS }
export type { AgentModelCatalogFailure }

// Persist successful display catalogs; launch proof requires fresh in-process discovery.

export const AGENT_MODEL_CATALOG_MAX_ENTRIES = 256

import {
  refreshAgentModelCatalogListing,
  retireAgentModelCatalogListing,
  type AgentModelCatalogListModels,
  type AgentModelCatalogListingBudget,
  type InFlightListing
} from './agent-model-catalog-lister'
export type { AgentModelCatalogSessionAccess } from './agent-model-catalog-lister'

export class AgentModelCatalogStore {
  private readonly entries = new Map<string, AgentModelCatalogEntry>()
  readonly failures: AgentModelCatalogFailures
  private readonly refreshes = new Map<string, InFlightListing>()
  private readonly listingWaiters = new AgentModelCatalogListingWaiters(
    (fingerprint) => this.get(fingerprint),
    (fingerprint) => this.refreshes.has(fingerprint)
  )
  // Changed launch commands/env invalidate catalogs until rediscovery.
  private readonly inputs: AgentModelCatalogInputs
  private readonly dueEntries = new Set<string>()
  private readonly partialAttempts = new Map<string, { agent: string; at: number }>()
  private readonly retirementRevisions = new Map<string, number>()
  // Aborts when an agent's scopes are next retired.
  readonly retirements = createAgentModelCatalogFences<string>()
  private readonly retiredObservations = new Set<string>()
  private persistence: AgentModelCatalogPersistence | null = null
  readonly efforts: ReturnType<typeof createAgentModelEffortDiscovery>
  private readonly now: () => number
  private readonly persistenceTtlMs: number

  constructor(options?: { now?: () => number; persistenceTtlMs?: number }) {
    this.now = options?.now ?? Date.now
    this.persistenceTtlMs = options?.persistenceTtlMs ?? AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS
    this.failures = new AgentModelCatalogFailures(this.now)
    this.inputs = new AgentModelCatalogInputs({
      entries: this.entries,
      refreshes: this.refreshes,
      dueEntries: this.dueEntries,
      failures: this.failures,
      partialAttempts: this.partialAttempts,
      listingWaiters: this.listingWaiters,
      agents: () => agentModelCatalogLaunchAgents(this.retirementRevisions, this.entries),
      retireAgent: (agent) => this.expireFailures(agent),
      invalidateVerification: (fingerprint) =>
        invalidateAgentModelCatalogVerification(this.lifetimeState(), fingerprint),
      cap: AGENT_MODEL_CATALOG_MAX_ENTRIES
    })
    this.efforts = createAgentModelEffortDiscovery({
      entries: this.entries,
      refreshes: this.refreshes,
      attempts: this.partialAttempts,
      failed: (key) => this.hasActiveFailure(key),
      now: this.now,
      cap: AGENT_MODEL_CATALOG_MAX_ENTRIES
    })
  }

  /** In-process listings take precedence over hydrated entries. */
  async attachPersistence(persistence: AgentModelCatalogPersistence): Promise<void> {
    this.persistence = persistence
    const loaded = await persistence.load()
    if (
      this.persistence === persistence &&
      hydratePersistedAgentModelCatalogEntries(this.lifetimeState(), loaded)
    ) {
      persistence.save(() => [...this.entries.values()])
    }
  }

  flushPersistence(): Promise<void> {
    return this.persistence?.flush() ?? Promise.resolve()
  }

  get(fingerprint: string): AgentModelCatalogEntry | null {
    const entry = this.entries.get(fingerprint)
    if (!entry) {
      return null
    }
    this.entries.delete(fingerprint)
    this.entries.set(fingerprint, entry)
    return entry
  }

  /** A known superseded invocation cannot be certified by resolving its old base key again. */
  observation(fingerprint: string): AgentModelCatalogEntry | null {
    return this.retiredObservations.has(fingerprint) ? null : this.get(fingerprint)
  }

  /** Whether any account's catalog of `agent` is saved here. */
  hasEntryForAgent(agent: string): boolean {
    return [...this.entries.values()].some((entry) => entry.agent === agent)
  }

  /** Live saves must not delay account-level discovery. */
  isStale(entry: AgentModelCatalogEntry): boolean {
    return agentModelCatalogEntryIsStale(entry, this.dueEntries.has(entry.fingerprint), this.now())
  }

  failureDetail = (fingerprint: string): string | null => this.failures.detail(fingerprint)

  hasActiveFailure = (fingerprint: string): boolean => this.failures.isActive(fingerprint)

  failure = (fingerprint: string): AgentModelCatalogFailure | null => this.failures.get(fingerprint)

  probeFailed: AgentModelCatalogFailures['probeFailed'] = (...failure) =>
    recordAgentModelCatalogProbeFailure(this.lifetimeState(), ...failure)

  retirementRevision(agent: string): number {
    const revision = this.retirementRevisions.get(agent) ?? 0
    this.retirementRevisions.set(agent, revision)
    return revision
  }

  private retireListings(agent: string): void {
    this.retirementRevisions.set(agent, this.retirementRevision(agent) + 1)
    this.retirements.retire(agent)
    for (const [fingerprint, flight] of this.refreshes) {
      if (flight.agent === agent) {
        retireAgentModelCatalogListing(this.refreshes, this.listingWaiters, fingerprint, flight)
      }
    }
  }

  expireLaunchScopes(affected: (agent: string) => boolean = () => true): void {
    for (const agent of agentModelCatalogLaunchAgents(this.retirementRevisions, this.entries)) {
      if (affected(agent)) {
        this.expireAgent(agent)
      }
    }
  }

  expireFailures(agent: string): void {
    this.retireListings(agent)
    this.failures.expireAgent(agent)
  }

  observeInputs = (fingerprint: string, stamp: string | undefined): void =>
    this.inputs.observeInputs(fingerprint, stamp)

  refreshInputs = (userInitiated: boolean): void => this.inputs.refreshInputs(userInitiated)

  expireScopes = (agent?: string): void => this.inputs.expireScopes(agent)

  /** A user's Refresh of one catalog: a listing already running for it stands, else its next read
   *  lists again past any failure hold. Its agent's other catalogs and chats are untouched. */
  relistScope = (fingerprint: string): void => this.inputs.relistScope(fingerprint)

  /** These catalogs' login now holds another account: the rows seen under it go, they list again. */
  forgetSeenRows = (...forget: Parameters<AgentModelCatalogInputs['forgetSeenRows']>): void =>
    this.inputs.forgetSeenRows(...forget)

  /** The listings running now, for a later forgetSeenRows to tell from newer ones. */
  runningListings = (): ReadonlySet<InFlightListing> => new Set(this.refreshes.values())

  expireFailure = (fingerprint: string): void => this.failures.expire(fingerprint)

  clearAgentUnavailable: AgentModelCatalogFailures['clearAgentUnavailable'] = (...args) =>
    this.failures.clearAgentUnavailable(...args)

  expireAgent(agent: string): void {
    this.retireListings(agent)
    retireAgentModelCatalogObservations(
      this.entries,
      this.dueEntries,
      this.retiredObservations,
      this.partialAttempts,
      agent
    )
    this.failures.expireAgent(agent)
  }

  recordSuccess(
    fingerprint: string,
    agent: string,
    success: AgentModelCatalogSuccess,
    source: AgentModelCatalogSource
  ): AgentModelCatalogEntry | null {
    const entry = this.writeSuccess(fingerprint, agent, success, source)
    this.listingWaiters.notify(fingerprint)
    return entry
  }

  private readonly lifetimeState = () => ({
    entries: this.entries,
    retiredObservations: this.retiredObservations,
    dueEntries: this.dueEntries,
    failures: this.failures,
    efforts: this.efforts,
    now: this.now,
    persistenceTtlMs: this.persistenceTtlMs,
    inputStampFor: (fingerprint: string) => this.inputs.stampFor(fingerprint),
    hydrateStamp: (fingerprint: string, stamp: string) =>
      this.inputs.hydrateStamp(fingerprint, stamp),
    persistence: this.persistence,
    evict: () => this.evictOverCap(),
    notify: (fingerprint: string) => this.listingWaiters.notify(fingerprint)
  })

  /** Learn defaults only for existing catalogs; null clears facts the next chat no longer resolves. */
  recordConfiguredDefault(
    fingerprint: string,
    choice: AgentModelCatalogConfiguredChoice | null,
    source?: AgentModelCatalogEntry['live']
  ): void {
    recordAgentModelCatalogConfiguredDefault(this.lifetimeState(), fingerprint, choice, source)
  }

  private readonly writeSuccess = createAgentModelCatalogSuccessWriter(this.lifetimeState)

  refresh(
    fingerprint: string,
    agent: string,
    listModels: AgentModelCatalogListModels,
    budget?: AgentModelCatalogListingBudget,
    selectedModel?: string
  ): Promise<AgentModelCatalogEntry | null> {
    this.isListing(fingerprint)
    return refreshAgentModelCatalogListing({
      fingerprint,
      agent,
      listModels,
      selectedModel,
      maxTargets: AGENT_MODEL_CATALOG_MAX_ENTRIES,
      targetDue: (model) => this.efforts.due(fingerprint, model),
      targetAttempted: (model) => this.efforts.attempted(fingerprint, agent, model),
      budget,
      refreshes: this.refreshes,
      listingWaiters: this.listingWaiters,
      failed: (error) => {
        if (this.entries.has(fingerprint)) {
          this.dueEntries.add(fingerprint)
        }
        this.partialAttempts.delete(fingerprint)
        this.probeFailed(fingerprint, agent, error)
      },
      writeSuccess: (...args) => this.writeSuccess(...args)
    })
  }

  flushProgress = (key: string): void => this.refreshes.get(key)?.flush()

  isListing(fingerprint: string): boolean {
    const flight = this.refreshes.get(fingerprint)
    if (flight && !flight.current()) {
      retireAgentModelCatalogListing(this.refreshes, this.listingWaiters, fingerprint, flight)
    }
    return this.refreshes.has(fingerprint)
  }

  clearPartialAttempts(): void {
    this.partialAttempts.clear()
  }

  verified(entry: AgentModelCatalogEntry, requireConfiguredDefault = false): boolean {
    return (
      !this.isStale(entry) &&
      !entry.unavailable &&
      (!independentAgentModelCatalog(entry.agent) || entry.discovered?.complete === true) &&
      !this.hasActiveFailure(entry.fingerprint) &&
      !this.failure(entry.fingerprint)?.unavailable &&
      agentModelCatalogDefaultVerified(entry, this.partialAttempts, requireConfiguredDefault)
    )
  }

  pendingListing(
    ...wait: Parameters<AgentModelCatalogListingWaiters['wait']>
  ): ReturnType<AgentModelCatalogListingWaiters['wait']> {
    // Waiting on a queued listing keeps it queued.
    this.refreshes.get(wait[0])?.hold(wait[3])
    return this.listingWaiters.wait(...wait)
  }

  shouldRefresh(fingerprint: string): boolean {
    if (this.isListing(fingerprint) || this.hasActiveFailure(fingerprint)) {
      return false
    }
    const entry = this.entries.get(fingerprint)
    return !this.partialAttempts.has(fingerprint) && (!entry || this.isStale(entry))
  }

  /** Only probes can refresh expired unavailability, even beside a fresh live catalog. */
  heldReasonDue(fingerprint: string): boolean {
    return this.failures.unavailableDue(fingerprint)
  }

  probeDue(fingerprint: string): boolean {
    return (
      this.shouldRefresh(fingerprint) ||
      (!this.isListing(fingerprint) && this.heldReasonDue(fingerprint))
    )
  }

  private evictOverCap(): boolean {
    return evictAgentModelCatalogEntries(
      this.entries,
      this.dueEntries,
      this.partialAttempts,
      AGENT_MODEL_CATALOG_MAX_ENTRIES,
      this.retiredObservations
    )
  }
}

export const agentModelCatalogStore = new AgentModelCatalogStore()
