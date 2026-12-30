import { agentModelCatalogEntry, type AgentModelCatalogEntry } from './agent-model-catalog-entry'
import {
  PROCESS_CATALOG_STAMP,
  type AgentModelCatalogStampScope
} from './agent-model-catalog-discovery'
import { serializedAgentModelCatalogListing } from './agent-model-catalog-listing-key'
import { withSeenRows } from './agent-model-catalog-seen-rows'
import type { AgentModelCatalogFailures } from './agent-model-catalog-failures'
import type { AgentModelCatalogListingWaiters } from './agent-model-catalog-listing-waiters'
import { retireAgentModelCatalogListing, type InFlightListing } from './agent-model-catalog-lister'

function sameStamp(value: string | null | undefined, stamp: string, alternate?: string): boolean {
  return value != null && (value === stamp || value === alternate)
}

function reconcileChatDefault(
  entry: AgentModelCatalogEntry,
  stamp: string | undefined,
  alternate?: string,
  observed?: string | null
): AgentModelCatalogEntry {
  if (
    stamp === undefined ||
    !entry.configured ||
    entry.configured.fromDiscovery ||
    (!entry.live && entry.configured.inputStamp === undefined)
  ) {
    return entry
  }
  const fallback = stamp.startsWith(PROCESS_CATALOG_STAMP)
  const previous =
    fallback && observed?.startsWith(PROCESS_CATALOG_STAMP)
      ? observed
      : (entry.configured.inputStamp ?? entry.inputStamp)
  const switchedSource =
    previous !== undefined && fallback !== previous.startsWith(PROCESS_CATALOG_STAMP)
  if (sameStamp(previous, stamp, alternate) || (fallback && switchedSource)) {
    return entry
  }
  if (previous === undefined || switchedSource) {
    return { ...entry, configured: { ...entry.configured, inputStamp: stamp } }
  }
  const listingCurrent = entry.inputStamp === stamp
  const cleared = agentModelCatalogEntry(
    entry.agent,
    entry.fingerprint,
    entry.discovered,
    serializedAgentModelCatalogListing(entry.live),
    null,
    listingCurrent ? entry.inputStamp : undefined,
    entry.unavailable,
    listingCurrent ? entry.verifiedAt : undefined
  )
  return withSeenRows(cleared, entry.seen) ?? entry
}

type Stamp = {
  current: string | null
  last?: string
  fallback?: string
  alternate?: string
  /** The only folder `current` applies to, if its command or config files depend on the folder. */
  folder?: string
  /** Start of the newest lookup whose result we accepted. */
  read: number
  /** Observation of the last concrete value, even before we know whether it was a change. */
  since: number
  changed: number
}

export class AgentModelCatalogInputs {
  private readonly inputStamps = new Map<string, Stamp>()
  private readonly pinned = new Map<string, { uses: number; stamp?: Stamp }>()
  private readonly pending = new Set<number>()
  private readonly evicted = new Map<string, { stamp: Stamp; through: number }>()
  private revision = 0
  private forgottenThrough = 0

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
      invalidateVerification: (fingerprint: string) => void
      save: (entry: AgentModelCatalogEntry) => void
      cap: number
    }
  ) {}

  private stamp(key: string): Stamp | undefined {
    return this.inputStamps.get(key) ?? this.evicted.get(key)?.stamp ?? this.pinned.get(key)?.stamp
  }

  stampFor(fingerprint: string): string | null | undefined {
    return this.stamp(fingerprint)?.current
  }

  /** The folder or invocation that identifies this operation's scope may still be resolving. */
  capture() {
    const read = ++this.revision
    this.pending.add(read)
    let lookup = read
    let since = read
    let pinned: string | undefined
    const tracked = () => pinned !== undefined || lookup > this.forgottenThrough
    const releaseUnknown = () => {
      if (!this.pending.delete(read)) {
        return
      }
      const oldest = this.pending.values().next().value
      for (const [key, item] of this.evicted) {
        if (oldest !== undefined && item.through >= oldest) {
          break
        }
        this.evicted.delete(key)
      }
    }
    return {
      // A slow workspace check must not retain every unrelated eviction.
      pin: (key: string) => {
        if (this.pending.has(read) && tracked()) {
          pinned = key
          const held = this.pinned.get(key) ?? { uses: 0, stamp: this.stamp(key) }
          held.uses += 1
          this.pinned.set(key, held)
        }
        releaseUnknown()
      },
      // Even the first settings read is too late if it completed after the child started.
      currentLaunchDefault: (key: string) => tracked() && (this.stamp(key)?.since ?? 0) <= since,
      currentDefault: (key: string, expected?: string) => {
        const latest = this.stamp(key)
        return (
          tracked() &&
          (latest?.changed ?? 0) <= since &&
          (expected === undefined || latest?.last === expected || latest?.alternate === expected)
        )
      },
      recover: () => {
        lookup = ++this.revision
      },
      matches: (key: string, stamp: string | undefined, alternate?: string) => {
        const latest = this.stamp(key)
        return (
          tracked() &&
          (!latest ||
            latest.read <= lookup ||
            stamp === undefined ||
            (latest.current !== null && sameStamp(stamp, latest.current, latest.alternate)) ||
            sameStamp(latest.fallback, stamp, alternate))
        )
      },
      observe: (
        key: string,
        stamp: string | undefined,
        scope: AgentModelCatalogStampScope = {},
        spawned?: boolean
      ) => {
        const alternate = scope.alternateInputStamp
        if (!tracked()) {
          return false
        }
        const prior = this.stamp(key)
        // Only a pre-spawn match can confirm an edit another reader noticed first.
        if (
          spawned !== undefined &&
          prior &&
          prior.changed > since &&
          (spawned || !stamp || !sameStamp(prior.current, stamp, alternate))
        ) {
          return false
        }
        if (
          stamp?.startsWith(PROCESS_CATALOG_STAMP) &&
          prior?.current &&
          !prior.current.startsWith(PROCESS_CATALOG_STAMP)
        ) {
          if (prior.read > lookup) {
            return sameStamp(prior.fallback, stamp, alternate)
          }
          const matchesProfile = sameStamp(PROCESS_CATALOG_STAMP + prior.current, stamp, alternate)
          if (lookup === read || matchesProfile) {
            // Recheck inventory after a restart. A timeout alone cannot disprove a profile's default.
            if (prior.read === 0 && !matchesProfile) {
              this.expireScope(key)
            }
            prior.fallback ??= stamp
            if (sameStamp(prior.fallback, stamp, alternate)) {
              prior.read = lookup
              return true
            }
          }
        }
        // A launch can confirm the same settings without switching an in-flight listing's folder.
        const accepted =
          spawned !== undefined && alternate && prior?.current === alternate
            ? this.observeInputs(key, alternate, lookup, { alternateInputStamp: stamp })
            : this.observeInputs(key, stamp, lookup, scope)
        if (!spawned && (accepted || stamp === prior?.last || stamp === prior?.alternate)) {
          since = this.revision
        }
        return accepted
      },
      release: () => {
        releaseUnknown()
        if (pinned !== undefined) {
          if (--this.pinned.get(pinned)!.uses === 0) {
            this.pinned.delete(pinned)
          }
          pinned = undefined
        }
      }
    }
  }

  private remember(key: string, stamp: Stamp): void {
    this.evicted.delete(key)
    this.inputStamps.delete(key)
    this.inputStamps.set(key, stamp)
    if (this.inputStamps.size > this.state.cap) {
      const [oldest, old] = this.inputStamps.entries().next().value!
      const held = this.pinned.get(oldest)
      if (held) {
        held.stamp = old
      }
      // Retain only until overlapping reads and queued chat reports finish.
      if (this.pending.size) {
        this.evicted.set(oldest, { stamp: old, through: this.revision })
        // A stalled folder lookup may outlive an entire second catalog. Discard unprovable reads.
        if (this.evicted.size > this.state.cap) {
          const [lost, { through }] = this.evicted.entries().next().value!
          this.forgottenThrough = through
          this.evicted.delete(lost)
        }
      }
      this.inputStamps.delete(oldest)
    }
  }

  /** A prepared listing can replace its own stamp without retiring itself. */
  hydrateStamp(key: string, stamp: string, prepared = false): void {
    const read = prepared ? ++this.revision : 0
    const previous = prepared ? this.stamp(key) : undefined
    if (previous?.last === stamp) {
      this.remember(key, { ...previous, current: stamp, read })
      return
    }
    const last = prepared ? stamp : (this.state.entries.get(key)?.configured?.inputStamp ?? stamp)
    this.remember(key, { current: stamp, last, read, since: read, changed: read })
  }

  reconcileLoaded(entry: AgentModelCatalogEntry): AgentModelCatalogEntry {
    const observed = this.stamp(entry.fingerprint)
    const prior = entry.configured?.inputStamp ?? entry.inputStamp
    if (
      observed?.last !== undefined &&
      prior !== undefined &&
      !sameStamp(prior, observed.last, observed.alternate)
    ) {
      // Loading can prove a change after a chat already reported under the newer stamp.
      observed.changed = observed.since
    }
    return reconcileChatDefault(entry, observed?.last, observed?.alternate)
  }

  observeInputs(
    fingerprint: string,
    stamp: string | undefined,
    read = ++this.revision,
    scope: AgentModelCatalogStampScope = {}
  ): boolean {
    const { alternateInputStamp: alternate, stampFolder: folder } = scope
    const previous = this.stamp(fingerprint)
    const current = stamp ?? null
    if (previous && previous.read > read && previous.current !== alternate) {
      return stamp === undefined || previous.current === stamp
    }
    if (scope.joinsFolderListing && this.joinRunningListing(fingerprint, read, alternate)) {
      return true
    }
    const entry = this.state.entries.get(fingerprint)
    const prior = previous?.last ?? entry?.configured?.inputStamp ?? entry?.inputStamp
    const changed = stamp !== undefined && !sameStamp(prior, stamp, alternate)
    const since = changed ? ++this.revision : (previous?.since ?? 0)
    this.remember(fingerprint, {
      current,
      last: stamp ?? prior,
      alternate: stamp === undefined ? previous?.alternate : alternate,
      folder,
      // Switching between equivalent listings must not let an older edit win.
      read: Math.max(read, previous?.read ?? 0),
      since,
      changed: changed && prior !== undefined ? since : (previous?.changed ?? 0)
    })
    const next =
      entry &&
      reconcileChatDefault(entry, stamp, alternate, previous?.fallback ?? previous?.current)
    if (next && next !== entry) {
      this.state.entries.set(fingerprint, next)
      this.state.save(next)
    }
    if (previous?.current !== current && (previous || entry)) {
      // Another folder's command or config is no change to this one: re-asking would end listings in turn.
      this.expireScope(fingerprint, previous?.folder === folder)
    }
    return true
  }

  /** Keeps the running listing's own stamp, so a later folder read still matches it. */
  private joinRunningListing(fingerprint: string, read: number, alternate?: string): boolean {
    const previous = this.stamp(fingerprint)
    if (
      !alternate ||
      previous?.current !== alternate ||
      !this.state.refreshes.get(fingerprint)?.current()
    ) {
      return false
    }
    this.remember(fingerprint, { ...previous, read: Math.max(read, previous.read) })
    return true
  }

  lastStampFor(fingerprint: string): string | undefined {
    return this.stamp(fingerprint)?.last
  }

  expireScope(fingerprint: string, askAgain = true): void {
    const flight = this.state.refreshes.get(fingerprint)
    if (flight) {
      // Normal completion, including errors and empty success, never signals replacement.
      if (askAgain) {
        flight.invalidated.abort()
      }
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
