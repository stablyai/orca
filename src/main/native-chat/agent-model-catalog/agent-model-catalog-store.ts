import { BoundedMap } from '#shared/collections/bounded-map'
import {
  lacksPublishedClaudeModel,
  type ClaudeListingProof
} from '../../claude/model-catalog/claude-published-models'
import { AgentModelCatalogInputs } from './agent-model-catalog-inputs'
import { createAgentModelEffortDiscovery } from './agent-model-catalog-effort-discovery'
import { createAgentModelCatalogFences } from './agent-model-catalog-fences'
import {
  evictAgentModelCatalogEntries,
  recordAgentModelCatalogConfiguredDefault,
  createAgentModelCatalogSuccessWriter,
  retireAgentModelCatalogObservations,
  agentModelCatalogLaunchAgents
} from './agent-model-catalog-entry-lifetime'
import {
  agentModelCatalogEntryIsStale,
  agentModelCatalogEntryIsVerified,
  claudePartialAttemptHeld,
  invalidateAgentModelCatalogVerification,
  recordAgentModelCatalogListingFailure,
  recordAgentModelCatalogProbeFailure
} from './agent-model-catalog-verification'
import {
  AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS,
  hydratePersistedAgentModelCatalogEntries
} from './agent-model-catalog-hydration'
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
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  AgentModelCatalogFailures,
  type AgentModelCatalogFailure
} from './agent-model-catalog-failures'
import {
  AGENT_MODEL_CATALOG_PICKER_WAIT_MS,
  AgentModelCatalogListingWaiters
} from './agent-model-catalog-listing-waiters'

export {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS,
  AGENT_MODEL_CATALOG_PICKER_WAIT_MS
}
export type { AgentModelCatalogFailure }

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
  private readonly proofs = new BoundedMap<
    string,
    { stamp?: string | null; proof?: ClaudeListingProof }
  >({ maxEntries: AGENT_MODEL_CATALOG_MAX_ENTRIES })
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
    return (
      agentModelCatalogEntryIsStale(entry, this.dueEntries.has(entry.fingerprint), this.now()) ||
      this.awaitsProof(entry)
    )
  }

  /** Saved before this start without its login proof, which its missing models need to show again. */
  private readonly awaitsProof = ({ agent, fingerprint, models }: AgentModelCatalogEntry) =>
    agent === 'claude' && !this.proofs.has(fingerprint) && lacksPublishedClaudeModel(models)

  private readonly noteProof = (fingerprint: string, proof?: ClaudeListingProof): void =>
    void this.proofs.set(fingerprint, { stamp: this.inputs.stampFor(fingerprint), proof })

  /** What the last answer proved of its login, until its account, program or settings change. */
  proof(fingerprint: string): ClaudeListingProof | undefined {
    const { stamp, proof } = this.proofs.get(fingerprint) ?? {}
    return stamp && stamp === this.inputs.stampFor(fingerprint) ? proof : undefined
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
    // The next Claude check may be another account's, so it replaces these lists even signed out.
    for (const entry of agent === 'claude' ? this.entries.values() : []) {
      if (entry.agent === agent) {
        invalidateAgentModelCatalogVerification(this.lifetimeState(), entry.fingerprint)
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

  private readonly lifetimeState = (startedAt?: number) => ({
    startedAt,
    noteProof: this.noteProof,
    awaitsProof: this.awaitsProof,
    entries: this.entries,
    retiredObservations: this.retiredObservations,
    dueEntries: this.dueEntries,
    partialAttempts: this.partialAttempts,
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
    const startedAt = agent === 'dsh' ? this.now() : undefined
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
      hydrateStamp: (stamp) => this.inputs.hydrateStamp(fingerprint, stamp),
      failed: (error) =>
        recordAgentModelCatalogListingFailure(this.lifetimeState(), fingerprint, agent, error),
      writeSuccess: createAgentModelCatalogSuccessWriter(() => this.lifetimeState(startedAt))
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

  verified(entry: AgentModelCatalogEntry): boolean {
    const { dueEntries, failures } = this
    return agentModelCatalogEntryIsVerified({ dueEntries, failures }, entry, this.now())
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
    const retryAt = entry?.startupFallback?.retryAt
    return (
      !this.partialAttempts.has(fingerprint) &&
      (!entry || this.isStale(entry) || (retryAt !== undefined && this.now() >= retryAt))
    )
  }

  /** Only probes can refresh expired unavailability, even beside a fresh live catalog. */
  probeDue(fingerprint: string): boolean {
    return (
      !claudePartialAttemptHeld(this.partialAttempts, fingerprint, this.now()) &&
      (this.shouldRefresh(fingerprint) ||
        (!this.isListing(fingerprint) && this.failures.unavailableDue(fingerprint)))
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
