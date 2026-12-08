import { mapWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import type {
  FederationAwayReason,
  FederationDispatchLease,
  FederationLeaseEvent,
  FederationLeaseList,
  FederationLeaseResolution,
  FederationServerLease
} from '../../../../../shared/orchestration/federation/federation-lease-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  ensureDispatchLease,
  forgetDispatchLeases,
  listDispatchLeases,
  listServerLeases,
  readDispatchLease,
  readServerLease,
  reopenDispatchLease,
  resolveDispatchLease,
  writeServerLease,
  type StoredDispatchLease
} from '../../db/federation/federation-lease-store'
import {
  listActiveLeasedDispatches,
  readLeasedDispatchFacts
} from '../../db/federation/leased-dispatch-facts'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import { commitServerProbe, returnedOldCopyEvent } from './federation-lease-commit'
import { replayLeaseEvents } from './federation-lease-replay'
import type { FederationLeaseEvidenceProvider } from './federation-lease-evidence'
import { probeLeasedServer, type FederationLeaseConfig } from './federation-lease-probe'
import { presentDispatchLease, type FederationProbeOutcome } from './federation-lease-transitions'
import { awayMarkedLease, unsettledWorkCount } from './federation-lease-decisions'
import { FederationLeaseProviders } from './federation-lease-providers'
import { addDoubtedServers, addQuietServers } from './federation-lease-quiet-servers'

const PROBE_CONCURRENCY = 4
/** How often a monitor with no work checks whether some appeared without anyone waking it. */
const IDLE_CHECK_MS = 30_000
/** How often hosts with a lease but no work are rechecked, so a gone one stops counting as live. */
const IDLE_PROBE_MS = 5 * 60_000

export type FederationLeaseDeps = {
  db: () => OrchestrationDb
  transport: () => OrchestrationEnvironmentTransport | null
  evidence: FederationLeaseEvidenceProvider | null
  config: FederationLeaseConfig
  /** Paired server names the evidence command may judge, beside any registry's scopes. */
  evidenceNames?: RegExp | null
  now?: () => number
}

/** Settled for good here. A replaced one stays probed until its host reports the old copy settled,
 *  even on a server reported gone: a pod recreated on a kept volume would run the old copy again. */
function needsNoProbe(lease: StoredDispatchLease | null): boolean {
  return lease?.resolution?.kind === 'abandoned'
}

/** Holds a lease on every paired server running this Orca's work and raises events on its changes.
 *  The probe loop runs only while such work exists; ensure() restarts it. */
export class FederationLeaseMonitor {
  private readonly listeners = new Set<(event: FederationLeaseEvent) => void>()
  readonly providers: FederationLeaseProviders
  private readonly lastEvidenceAt = new Map<string, number>()
  private lastIdleProbeAt = 0
  private readonly watchedSince: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  // An ensure() that came while a probe ran: schedule again when it ends, whatever its generation.
  private rearm = false
  // A probe started under an older generation or database neither writes nor publishes.
  private generation = 0

  constructor(private readonly deps: FederationLeaseDeps) {
    this.watchedSince = this.now()
    this.providers = new FederationLeaseProviders(deps.evidenceNames ?? null)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  ensure(): void {
    if (this.running) {
      this.rearm = true
    } else if (!this.timer) {
      this.schedule(0)
    }
  }

  stop(): void {
    this.generation += 1
    this.rearm = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  subscribe(
    listener: (event: FederationLeaseEvent) => void,
    options: { replayLost?: boolean } = {}
  ): () => void {
    this.listeners.add(listener)
    if (options.replayLost) {
      // A database closed or swapped meanwhile has nothing to replay; the subscription stays.
      try {
        const { servers, dispatches } = this.list()
        replayLeaseEvents(this.deps.db(), servers, dispatches).forEach((event) => listener(event))
      } catch (error) {
        console.warn('[orchestration] Federation lease replay skipped:', error)
      }
    }
    return () => this.listeners.delete(listener)
  }

  list(): FederationLeaseList {
    const db = this.deps.db()
    const watched = new Set([
      ...listActiveLeasedDispatches(db).map((facts) => facts.environmentId),
      ...this.providers.busyServerIds()
    ])
    return {
      servers: listServerLeases(db).map((lease) => ({
        ...lease,
        watched: watched.has(lease.environmentId)
      })),
      dispatches: listDispatchLeases(db).map((stored) =>
        presentDispatchLease(stored, readLeasedDispatchFacts(db, stored.dispatchId))
      )
    }
  }

  getDispatchLease(dispatchId: string): FederationDispatchLease | null {
    const db = this.deps.db()
    const stored = readDispatchLease(db, dispatchId)
    return stored ? presentDispatchLease(stored, readLeasedDispatchFacts(db, dispatchId)) : null
  }

  /** Compare-and-set: true only for the one caller that resolved it. Only an unresolved lease can be
   *  taken; a 'moving' one is settled (replaced or abandoned) only with the operationId that took it. */
  resolve(
    dispatchId: string,
    resolution: FederationLeaseResolution,
    options: { movingOperationId?: string } = {}
  ): boolean {
    const db = this.deps.db()
    const facts = readLeasedDispatchFacts(db, dispatchId)
    if (!facts) {
      return false
    }
    ensureDispatchLease(db, facts, new Date(this.now()).toISOString())
    const won = resolveDispatchLease(db, dispatchId, resolution, options.movingOperationId)
    if (won && resolution.kind === 'resumed') {
      reopenDispatchLease(db, dispatchId, resolution.at)
    }
    const zombie =
      won && resolution.kind === 'replaced'
        ? returnedOldCopyEvent(db, dispatchId, this.now())
        : null
    if (zombie) {
      this.emit(zombie)
    }
    return won
  }

  /** The user, or a controller that fenced the server, says it is gone. */
  confirmServerLost(environmentId: string): FederationServerLease | null {
    return this.decide(environmentId, { kind: 'lost', reason: 'user_confirmed' })
  }

  /** The owner removes a host from the fleet; refused while it still runs work nobody settled. */
  markServerLeft(environmentId: string): FederationServerLease | null {
    const unsettled = unsettledWorkCount(this.deps.db(), environmentId)
    if (unsettled > 0) {
      throw new Error(
        `${unsettled} dispatch(es) still run there; move or abandon them before it leaves.`
      )
    }
    return this.decide(environmentId, { kind: 'left' })
  }

  /** The owner says this host may go away (expected) or is back / rejoins (not expected). */
  setAwayExpected(environmentId: string, expected: boolean): FederationServerLease {
    const db = this.deps.db()
    const lease = awayMarkedLease(db, environmentId, expected, new Date(this.now()).toISOString())
    writeServerLease(db, lease)
    this.ensure()
    return lease
  }

  /** Pools and host registries say which hosts are down on purpose; returns the unregister call. */
  registerAwayProvider(provider: () => ReadonlyMap<string, FederationAwayReason>): () => void {
    return this.providers.registerAway(provider)
  }

  private decide(
    environmentId: string,
    outcome: Extract<FederationProbeOutcome, { kind: 'lost' | 'left' }>
  ): FederationServerLease | null {
    const db = this.deps.db()
    const events = commitServerProbe(db, {
      ...this.stepConfig(),
      environmentId,
      environmentName: readServerLease(db, environmentId)?.environmentName ?? null,
      outcome,
      evidence: null,
      now: this.now()
    })
    events.forEach((event) => this.emit(event))
    return readServerLease(db, environmentId)
  }

  private stepConfig() {
    return {
      watchedSince: this.watchedSince,
      suspectAfterMs: this.deps.config.suspectAfterMs,
      laptopGraceMs: this.deps.config.laptopGraceMs,
      awayMaxMs: this.deps.config.awayMaxMs
    }
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => void this.tick(), delayMs)
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    this.timer = null
    this.running = true
    const generation = this.generation
    let hasWork = false
    try {
      hasWork = await this.probeAll(generation)
    } catch (error) {
      console.warn('[orchestration] Federation lease probe failed:', error)
      hasWork = true
    } finally {
      this.running = false
    }
    if (this.rearm) {
      this.rearm = false
      this.schedule(0)
    } else if (generation === this.generation) {
      // With no work it still looks again now and then: a start can wake it before its row exists.
      this.schedule(hasWork ? this.deps.config.probeIntervalMs : IDLE_CHECK_MS)
    }
  }

  private async probeAll(generation: number): Promise<boolean> {
    const transport = this.deps.transport()
    if (!transport) {
      return false
    }
    const db = this.deps.db()
    const work = listActiveLeasedDispatches(db)
    this.forgetInactive(db, new Set(work.map((facts) => facts.dispatchId)))
    const servers = new Map<string, string | null>()
    const probed = new Set<string>()
    for (const facts of work) {
      probed.add(facts.dispatchId)
      if (!needsNoProbe(readDispatchLease(db, facts.dispatchId))) {
        servers.set(facts.environmentId, facts.environmentName)
      }
    }
    for (const environmentId of this.providers.busyServerIds()) {
      if (!servers.has(environmentId)) {
        servers.set(environmentId, readServerLease(db, environmentId)?.environmentName ?? null)
      }
    }
    addDoubtedServers(db, servers)
    const hasWork = servers.size > 0
    const idleDue = this.now() - this.lastIdleProbeAt >= IDLE_PROBE_MS
    if (idleDue) {
      this.lastIdleProbeAt = this.now()
    }
    addQuietServers(db, this.providers.poolAwayIds(), servers, idleDue)
    await mapWithConcurrency([...servers], PROBE_CONCURRENCY, async ([environmentId, name]) => {
      const timeoutMs = this.deps.config.probeTimeoutMs
      const away = this.providers.awayFor(environmentId)
      const left = readServerLease(db, environmentId)?.state === 'left'
      // A suspended pool member is not dialled (a dial could wake it), nor a host that left.
      const outcome: FederationProbeOutcome =
        away === 'pool_suspended' || left
          ? { kind: 'unreachable' }
          : await probeLeasedServer(transport, timeoutMs, environmentId)
      const suspect =
        readServerLease(db, environmentId)?.state === 'suspect' &&
        this.providers.evidenceAllowed(environmentId, name)
      const evidence =
        outcome.kind === 'unreachable' && suspect
          ? await this.readEvidence(environmentId, name)
          : null
      if (generation !== this.generation || this.deps.db() !== db) {
        return
      }
      const events = commitServerProbe(db, {
        environmentId,
        environmentName: name,
        outcome,
        evidence,
        away,
        probedDispatchIds: probed,
        keepLease: true,
        now: this.now(),
        ...this.stepConfig()
      })
      events.forEach((event) => this.emit(event))
    })
    return hasWork
  }

  /** Work that settled or was removed needs no lease; a lost one on a server that never comes back
   *  stays active on this Orca, so it keeps its row until its consumer resolves it. */
  private forgetInactive(db: OrchestrationDb, active: ReadonlySet<string>): void {
    forgetDispatchLeases(
      db,
      listDispatchLeases(db)
        .filter((lease) => !active.has(lease.dispatchId))
        .map((lease) => lease.dispatchId)
    )
  }

  private async readEvidence(environmentId: string, environmentName: string | null) {
    const provider = this.deps.evidence
    const last = this.lastEvidenceAt.get(environmentId) ?? 0
    if (!provider || this.now() - last < this.deps.config.evidenceIntervalMs) {
      return null
    }
    this.lastEvidenceAt.set(environmentId, this.now())
    return await provider({ environmentId, environmentName })
  }

  private emit(event: FederationLeaseEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[orchestration] Federation lease listener failed:', error)
      }
    }
  }
}
