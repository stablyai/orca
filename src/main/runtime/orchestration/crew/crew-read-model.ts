import { isDeepStrictEqual } from 'node:util'
import {
  CrewRelevance,
  crewIdentityFingerprint,
  crewShownBindings,
  type CrewInvalidation
} from './crew-changes'
import { buildCrewSnapshot } from './crew-party-snapshot'
import { readMovedCrewGraphIdentity } from './crew-graph-identity'
import { CrewReadInvalidations } from './crew-read-invalidations'
import { admitCrewWake, crewIdentityMoved, type CrewWakeSkips } from './crew-wake-admission'
import type { CrewIdentityRead, CrewReadDependencies } from './crew-read-dependencies'
import type { OrchestrationCrewSnapshot } from '../../../../shared/orchestration/orchestration-crew'
import { refreshCrewStatuses, type CrewHostDerivation } from './crew-host-derivation'
import {
  crewRebuildTrigger,
  crewHostBuilder,
  type CrewRebuildTrigger
} from './crew-host-rebuild-trace'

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
    return moved
  }

  private invalidate = (facets: CrewInvalidation) => {
    if (!this.admits(facets)) {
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
    // Kept past a hide only for the parties whose rows filtered wakes since: anyone else reads as after a release.
    if (
      this.listeners.size === 0 &&
      this.host &&
      (party === undefined || !this.departed.has(party))
    ) {
      this.changes.dirty.add('topology')
      this.forced = 'first-subscribe'
    }
    for (const left of this.departed) {
      if (left !== party) {
        this.partyRelevance.delete(left)
      }
    }
    this.departed.clear()
    this.listeners.set(listener, party)
    clearTimeout(this.release)
    this.release = undefined
    this.unwatch ??= this.watch(
      this.invalidate,
      this.readRelevance,
      () => this.listeners.size === 0
    )
    // A party joining reads rows the skipped wakes may have changed; stale Dispatches it shows rebuild on read.
    this.applySkippedStatus()
    return () => {
      if (!this.listeners.delete(listener)) {
        return
      }
      if (party !== undefined && ![...this.listeners.values()].includes(party)) {
        // Only the last party to leave is kept for: beside other listeners its rows stop filtering wakes.
        if (this.listeners.size === 0) {
          this.departed.add(party)
        } else {
          this.partyRelevance.delete(party)
        }
      }
      if (this.listeners.size === 0) {
        // The watch stays for the grace period, so the kept host sees every change; then nothing runs.
        this.release = setTimeout(this.releaseHost, CREW_HOST_GRACE_MS)
        this.release.unref?.()
      }
    }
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
    this.partyRelevance.clear()
    this.departed.clear()
    this.changes.release()
    this.identityDeferred = false
    this.forced = undefined
  }

  read = (address: string): OrchestrationCrewSnapshot => {
    try {
      // Unwatched, or kept for parties this one is not: a one-shot read has no watch keeping its rows current.
      if (this.listeners.size === 0 && !this.departed.has(address)) {
        const host = this.hosts.build('one-shot', this.readDependencies())
        return buildCrewSnapshot(address, { ...host.deps, now: Date.now() }, host)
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
    const joining = this.host !== undefined && !this.partyRelevance.has(address)
    if (joining && this.host) {
      this.changes.refreshSkippedTraffic(this.host.sourceInputs.invalidateTraffic)
    }
    let result = this.readOnce(address)
    const { shown } = result
    const subscribed = [...this.listeners.values()].some(
      (party) => party === address || party === undefined
    )
    const graphIdentity = this.host?.graphIdentity
    if (this.changes.showsSkippedWrite(address, shown)) {
      this.changes.dirty.add('topology')
      result = this.readOnce(address, 'stale-dispatch')
    } else if (
      joining &&
      this.generation === generation &&
      graphIdentity &&
      this.changes.checkJoiningIdentity(address, subscribed)
    ) {
      const fresh = readMovedCrewGraphIdentity(
        graphIdentity,
        shown,
        address,
        this.readDependencies(undefined, true)
      )
      if (fresh) {
        this.changes.dirty.add('topology')
        result = this.readOnce(address, 'party-joined', fresh)
      }
    }
    this.recordRelevance(address, result.shown, subscribed)
    return result.snapshot
  }

  /** A fresh host: nothing skipped yet, and parties that left read as new when they return. */
  private rebuilt(host: CrewHostDerivation): CrewHostDerivation {
    this.generation++
    this.changes.rebuilt()
    for (const party of this.departed) {
      this.partyRelevance.delete(party)
    }
    this.departed.clear()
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
      // A one-shot read has no watch to keep captured truth current.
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
      const deps = this.readDependencies(this.identitySkipped ? undefined : previous.deps)
      this.identitySkipped = false
      if (dirty.has('status')) {
        const { statuses, ...sources } = deps
        const relevance = this.relevance
        previous.registry.refreshRecordNames(deps.records, renamed)
        this.host = isDeepStrictEqual(
          crewShownBindings(previous.deps.statuses, relevance),
          crewShownBindings(statuses, relevance)
        )
          ? refreshCrewStatuses(previous, statuses)
          : this.rebuilt(
              this.hosts.build('status-identity', {
                ...sources,
                records: previous.deps.records,
                statuses
              })
            )
        if (this.skipped === 'status') {
          this.skipped = undefined
        }
      } else {
        this.host = previous
      }
      this.host.registry.refreshRecordNames(deps.records, renamed)
      this.host = {
        ...this.host,
        deps: {
          ...this.host.deps,
          name: deps.name,
          openIdentityRead: deps.openIdentityRead
        }
      }
    }
    if (dirty.has('traffic')) {
      this.host.sourceInputs.invalidateTraffic(trafficAddresses)
    }
    const shown = new CrewRelevance()
    const snapshot = buildCrewSnapshot(address, { ...this.host.deps, now }, this.host, shown)
    return { snapshot, shown }
  }

  private recordRelevance(address: string, shown: CrewRelevance, subscribed: boolean): void {
    // A one-shot read beside the mounted ones routes nothing: only a listening party's read counts.
    if (subscribed) {
      this.partyRelevance.set(address, shown)
    }
    // Kept while unchanged, so the session-write scope and its worktree cache hold across wakes.
    const union = CrewRelevance.union(this.partyRelevance.values())
    if (!this.relevance?.sameAs(union)) {
      this.relevance = union
    }
    try {
      this.identity = this.host && crewIdentityFingerprint(this.relevance, this.host.deps)
    } catch {
      this.identity = undefined
    }
  }
}
