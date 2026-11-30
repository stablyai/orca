import { CrewRelevance, type CrewInvalidation } from './crew-changes'
import { buildCrewSnapshot } from './crew-party-snapshot'
import { CrewReadInvalidations } from './crew-read-invalidations'
import { admitCrewWake, crewIdentityMoved, type CrewWakeSkips } from './crew-wake-admission'
import type { CrewIdentityRead, CrewReadDependencies } from './crew-read-dependencies'
import { CrewStatusPanes } from './crew-status-panes'
import type { OrchestrationCrewSnapshot } from '../../../../shared/orchestration/orchestration-crew'
import type { CrewHostDerivation } from './crew-host-derivation'
import {
  isCoveredByDepartedParty,
  recomputeCrewRelevanceAndIdentity,
  refreshCrewHostStatusOrNames
} from './crew-read-model-host-refresh'
import {
  crewRebuildTrigger,
  crewHostBuilder,
  type CrewRebuildTrigger
} from './crew-host-rebuild-trace'

/** One host derivation is shared by all mounted parties; it is released a grace period after the last subscriber leaves. */
/** How long the host outlives its last listener, so a hide/show or reconnect reuses it. */
export const CREW_HOST_GRACE_MS = 30_000

export class CrewReadModel {
  private host: CrewHostDerivation | undefined
  /** What every mounted party's last read showed, together; a new object only when that changed. */
  private relevance: CrewRelevance | undefined
  /** What each party's last read showed: a change wakes only the parties it concerns. */
  private readonly partyRelevance = new Map<string, CrewRelevance>()
  /** Status wakes skipped since the host was built: a party subscribing later may show them. */
  private skipped: 'status' | undefined
  private readonly changes = new CrewReadInvalidations()
  private generation = 0
  /** What the shown panes and handles resolved to at the last read. */
  private identity: string | undefined
  /** A skipped terminal record write: the next read captures the runtime's terminal records again. */
  private identitySkipped = false
  /** Each listener with the party it reads, when it said. */
  private readonly listeners = new Map<() => void, string | undefined>()
  private unwatch: ((() => void) & { resume?: () => void }) | undefined
  private release: ReturnType<typeof setTimeout> | undefined
  /** Why a subscribe forced the next rebuild, for its trace. */
  private forced: CrewRebuildTrigger | undefined
  /** Parties whose last listener left since the last subscribe: their rows still filter wakes, so their return reads fresh. */
  private readonly departed = new Set<string>()
  /** A terminal record write while nobody listened, checked by the next read instead of on every notice. */
  private identityDeferred = false
  private readonly hosts = crewHostBuilder(() => this.listeners.size)
  /** Panes whose hook status changed since the host's statuses were read, shown or not. */
  private readonly statusPanes = new CrewStatusPanes()

  constructor(
    private readonly readDependencies: (
      previous?: CrewReadDependencies,
      deferNames?: boolean
    ) => CrewReadDependencies,
    private readonly watch: (
      wake: (facets: CrewInvalidation) => void,
      relevance: () => CrewRelevance | null,
      /** Nobody listens: a source may note changes and compare them on `resume`, before the next read. */
      idle: () => boolean
    ) => (() => void) & { resume?: () => void }
  ) {}

  private readRelevance = (): CrewRelevance | null => (this.host && this.relevance) || null

  private readonly skips: CrewWakeSkips = {
    ...this.changes.recordWrites,
    deferIdentity: null,
    identityMoved: () => this.identityMoved(),
    status: () => {
      this.skipped ??= 'status'
    }
  }

  private admits(facets: CrewInvalidation): boolean {
    this.skips.deferIdentity =
      this.listeners.size === 0 ? () => (this.identityDeferred = true) : null
    return admitCrewWake(facets, this.readRelevance(), this.skips)
  }

  /** A terminal record write changes a crew only if one of its panes or handles now resolves differently. */
  private identityMoved(): boolean {
    const moved = crewIdentityMoved(this.relevance, this.host?.deps, this.identity)
    this.identitySkipped ||= !moved
    this.statusPanes.broaden(!moved)
    return moved
  }

  private invalidate = (facets: CrewInvalidation) => {
    // Noted before admission: a skipped pane's evidence must be current when a later read patches.
    if (!this.statusPanes.note(facets) || !this.admits(facets)) {
      return
    }
    this.changes.admit(facets)
    // Admitted for some crew: wake only the parties whose own rows it can change.
    for (const [listener, party] of this.listeners) {
      const relevance = party === undefined ? undefined : this.partyRelevance.get(party)
      if (!relevance || relevance.concerns(facets)) {
        listener()
      }
    }
  }

  /** `party` routes wakes: a change no row of that party shows does not wake it. */
  subscribe = (listener: () => void, party?: string): (() => void) => {
    // Kept past a hide only for the departed party whose rows filtered wakes since; anyone else reads fresh.
    // When no relevance filtered wakes (e.g. a retained unfiltered one-shot host), the host is already current.
    let restartWatch = false
    if (this.listeners.size === 0) {
      restartWatch = this.resetScopedHostIfUncovered(party, 'first-subscribe')
      this.departed.clear()
    }
    this.listeners.set(listener, party)
    clearTimeout(this.release)
    this.release = undefined
    this.ensureWatch(restartWatch)
    // A party joining reads rows the skipped wakes may have changed; stale Dispatches it shows rebuild on read.
    this.applySkippedStatus()
    return () => {
      if (!this.listeners.delete(listener)) {
        return
      }
      if (party !== undefined && ![...this.listeners.values()].includes(party)) {
        // Only the last party to leave (whose read populated relevance) is kept for.
        if (this.listeners.size === 0 && this.partyRelevance.has(party)) {
          this.departed.add(party)
        } else {
          this.partyRelevance.delete(party)
        }
      }
      if (this.listeners.size === 0) {
        // The watch stays for the grace period, so the kept host sees every change; then nothing runs.
        this.scheduleHostRelease()
      }
    }
  }

  private resetScopedHostIfUncovered(
    party: string | undefined,
    forced?: CrewRebuildTrigger
  ): boolean {
    const hasScopedState =
      this.departed.size > 0 || this.partyRelevance.size > 0 || this.relevance !== undefined
    if (!hasScopedState || isCoveredByDepartedParty(this.departed, this.partyRelevance, party)) {
      return false
    }
    this.partyRelevance.clear()
    this.departed.clear()
    this.relevance = this.identity = undefined
    if (this.host) {
      this.changes.dirty.add('topology')
      this.forced = forced ?? this.forced
    }
    return true
  }

  private ensureWatch(restart = false): void {
    if (restart) {
      this.unwatch?.()
      this.unwatch = undefined
    }
    this.unwatch ??= this.watch(
      this.invalidate,
      this.readRelevance,
      () => this.listeners.size === 0
    )
  }

  private scheduleHostRelease(): void {
    clearTimeout(this.release)
    this.release = setTimeout(this.releaseHost, CREW_HOST_GRACE_MS)
    this.release.unref?.()
  }

  private applySkippedStatus(): void {
    if (this.skipped === 'status') {
      this.changes.dirty.add('status').add('names')
    }
    this.skipped = undefined
  }

  private releaseHost = () => {
    this.release = undefined
    if (this.listeners.size > 0) {
      return
    }
    this.unwatch?.()
    this.unwatch = this.host = this.relevance = this.identity = this.skipped = undefined
    this.identityDeferred = false
    this.forced = undefined
    this.statusPanes.clear()
    this.partyRelevance.clear()
    this.departed.clear()
    this.changes.release()
  }

  read = (address: string): OrchestrationCrewSnapshot => {
    try {
      if (this.listeners.size === 0) {
        // Retain one-shot hosts across bursts (e.g., many open chats reading worker approvals)
        // under a watched grace window so subsequent reads reuse the derived host instead of rebuilding.
        // Never promote a scoped/departed-filtered host into an unfiltered host without rebuilding.
        this.ensureWatch(this.resetScopedHostIfUncovered(address))
        this.scheduleHostRelease()
      }
      this.unwatch?.resume?.()
      // A read kept for the party that left shows peers its rows did not: apply status wakes skipped since.
      if (this.listeners.size === 0) {
        this.applySkippedStatus()
      }
      return this.readFresh(address)
    } finally {
      this.hosts.settle()
    }
  }

  private readFresh(address: string): OrchestrationCrewSnapshot {
    const generation = this.generation
    // A retained unfiltered host admitted every change before the first subscriber.
    const host = this.host
    const joining = host && this.relevance && !this.partyRelevance.has(address)
    if (joining) {
      this.changes.refreshSkippedTraffic(host.sourceInputs.invalidateTraffic)
    }
    let result = this.readOnce(address)
    const { shown } = result
    const subscribed = [...this.listeners.values()].some(
      (party) => party === address || party === undefined
    )
    const graph = this.host?.graphIdentity
    if (this.changes.showsSkippedWrite(address, shown)) {
      this.changes.dirty.add('topology')
      result = this.readOnce(address, 'stale-dispatch')
    } else if (joining && this.listeners.size && this.generation === generation && graph) {
      const capture = () => this.readDependencies(undefined, true)
      const fresh = this.changes.probeIdentity(address, shown, graph, subscribed, capture)
      if (fresh) {
        this.changes.dirty.add('topology')
        result = this.readOnce(address, 'party-joined', fresh)
      }
    }
    // A one-shot read beside the mounted ones routes nothing: only a listening party's read counts.
    if (subscribed) {
      this.partyRelevance.set(address, result.shown)
    }
    const { relevance, identity } = recomputeCrewRelevanceAndIdentity(
      this.partyRelevance,
      this.relevance,
      this.host!.deps
    )
    this.relevance = relevance
    this.identity = identity
    return result.snapshot
  }

  /** A fresh host: nothing skipped yet, and parties that left read as new when they return. */
  /** `statusesFull`: the host's statuses were read for every pane. */
  private rebuilt(host: CrewHostDerivation, statusesFull = true): CrewHostDerivation {
    this.generation++
    this.changes.rebuilt()
    this.statusPanes.clear(statusesFull)
    if (this.listeners.size === 0) {
      this.partyRelevance.clear()
    }
    this.departed.clear()
    if (this.partyRelevance.size === 0) {
      const hadScopedRelevance = this.relevance !== undefined
      this.relevance = this.identity = undefined
      if (hadScopedRelevance && this.unwatch) {
        this.ensureWatch(true)
      }
    }
    return host
  }

  private readOnce(
    address: string,
    cause?: CrewRebuildTrigger,
    fresh?: { deps: CrewReadDependencies; identity: CrewIdentityRead }
  ): { snapshot: OrchestrationCrewSnapshot; shown: CrewRelevance } {
    if (this.identityDeferred) {
      this.identityDeferred = false
      if (this.identityMoved()) {
        // The deferred notices' record ids were not kept: capture records fresh.
        this.changes.dirty.add('topology').add('records')
      }
    }
    const now = Date.now()
    const { dirty, renamed, trafficAddresses } = this.changes.drain()
    this.host = this.changes.applyPatches(this.host, dirty)
    if (
      !this.host ||
      dirty.has('topology') ||
      dirty.has('records') ||
      now < this.host.now ||
      now >= this.host.expiresAt
    ) {
      const previous = this.host
      this.host = undefined
      let deps = fresh?.deps ?? this.readDependencies()
      this.identitySkipped = false
      if (previous && this.listeners.size && !dirty.has('records') && !this.forced) {
        previous.registry.refreshRecordNames(deps.records, renamed)
        deps = { ...deps, records: previous.deps.records }
      }
      // Build a fresh derived host (retained under watch during both subscribed and one-shot grace windows).
      const host = this.hosts.build(
        crewRebuildTrigger(previous, this.listeners.size > 0, dirty, now, cause ?? this.forced),
        deps,
        fresh?.identity
      )
      this.forced = undefined
      this.host = this.rebuilt(host)
      this.skipped = undefined
    } else if (dirty.has('status') || dirty.has('names')) {
      const previous = this.host
      this.host = undefined
      // After a skipped record write, rows read a fresh capture (a new peer may resolve through it).
      const depsFresh = this.identitySkipped
      this.identitySkipped = false
      const dirtyStatus = dirty.has('status')
      const refreshed = refreshCrewHostStatusOrNames({
        previous,
        depsFresh,
        readDependencies: this.readDependencies,
        dirtyStatus,
        renamed,
        relevance: this.relevance,
        statusPanes: this.statusPanes,
        keepScoped: this.listeners.size > 0 && this.partyRelevance.size > 0,
        buildStatusIdentity: (nextDeps) => this.hosts.build('status-identity', nextDeps)
      })
      this.host = refreshed.rebuilt
        ? this.rebuilt(refreshed.host, refreshed.statusesFull)
        : refreshed.host
      if (dirtyStatus && this.skipped === 'status') {
        this.skipped = undefined
      }
    }
    if (dirty.has('traffic')) {
      this.host.sourceInputs.invalidateTraffic(trafficAddresses)
    }
    const shown = new CrewRelevance()
    const snapshot = buildCrewSnapshot(address, { ...this.host.deps, now }, this.host, shown)
    return { snapshot, shown }
  }
}
