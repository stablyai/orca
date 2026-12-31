import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { BoundedMap } from '#shared/collections/bounded-map'
import type {
  StructuredAgentSessionReadOwner,
  StructuredAgentSessionReadSnapshot,
  WarmReadSnapshot
} from './structured-agent-session-read-owner-contract'
import {
  buildCompactWarmReadSnapshot,
  MAX_WARM_SNAPSHOT_ENTRY_BYTES,
  measureWarmReadSnapshot
} from './structured-agent-session-warm-snapshot'

const owners = new Map<string, StructuredAgentSessionReadOwner>()
const ownerListeners = new Map<string, Set<() => void>>()

function setOwner(key: string, owner: StructuredAgentSessionReadOwner | undefined): void {
  if (owner) {
    owners.set(key, owner)
  } else {
    owners.delete(key)
  }
  ownerListeners.get(key)?.forEach((notify) => notify())
}

/** A warm transcript can mount rows before its speculative reader commits. */
export function subscribeStructuredReadOwner(
  sessionId: string,
  target: RuntimeClientTarget,
  notify: () => void
): () => void {
  const key = structuredReadOwnerKey(sessionId, target)
  const listeners = ownerListeners.get(key) ?? new Set<() => void>()
  ownerListeners.set(key, listeners)
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
    if (listeners.size === 0) {
      ownerListeners.delete(key)
    }
  }
}

// Why: reopening a chat soon after its view was released paints this kept transcript at once and resumes from its
// cursor, instead of re-reading history behind a spinner. Keep only the 2 newest uncompacted owners within 12 MiB;
// the rest of the 16-chat working set stays warm in the compact 4 MiB warmSnapshots tier.
const KEPT_RELEASED_READ_OWNERS = 2
// Only the most-recent released scrolled-up chat keeps deep parked history; older kept ones trim to the first page.
const KEPT_PARKED_RELEASED_READ_OWNERS = 1
// Retain compact byte-bounded warm tails across the 16-chat working set so recent chats still reopen warm.
const KEPT_WARM_WORKING_SET_READ_OWNERS = 16
const KEPT_WARM_TAIL_SNAPSHOTS = KEPT_WARM_WORKING_SET_READ_OWNERS - KEPT_RELEASED_READ_OWNERS
const MAX_RELEASED_READ_OWNERS_BYTES = 12 * 1024 * 1024
const MAX_WARM_SNAPSHOT_TOTAL_BYTES = 4 * 1024 * 1024
const TARGET_WARM_SNAPSHOT_SHARE_BYTES = Math.floor(
  MAX_WARM_SNAPSHOT_TOTAL_BYTES / KEPT_WARM_TAIL_SNAPSHOTS
)
const released = new Map<string, StructuredAgentSessionReadOwner>()

const warmSnapshots = new BoundedMap<string, WarmReadSnapshot>({
  maxEntries: KEPT_WARM_TAIL_SNAPSHOTS,
  maxBytes: MAX_WARM_SNAPSHOT_TOTAL_BYTES,
  maxEntryBytes: MAX_WARM_SNAPSHOT_ENTRY_BYTES,
  sizeOf: (entry) => entry.bytes
})

function fairShare(entry: WarmReadSnapshot): WarmReadSnapshot {
  if (entry.bytes <= TARGET_WARM_SNAPSHOT_SHARE_BYTES) {
    return entry
  }
  return buildCompactWarmReadSnapshot(entry.snapshot, TARGET_WARM_SNAPSHOT_SHARE_BYTES) ?? entry
}

function admitWarmSnapshot(key: string, candidate: WarmReadSnapshot): void {
  warmSnapshots.delete(key)
  if (warmSnapshots.retainedBytes + candidate.bytes > MAX_WARM_SNAPSHOT_TOTAL_BYTES) {
    // Rewrite in LRU order so a smaller tier can save a chat without changing eviction priority.
    for (const [storedKey, stored] of warmSnapshots.entries()) {
      warmSnapshots.set(storedKey, fairShare(stored))
    }
    candidate = fairShare(candidate)
  }
  warmSnapshots.set(key, candidate)
}

export function structuredReadOwnerKey(
  sessionId: string,
  target: RuntimeClientTarget | null,
  unroutableHost = ''
): string {
  if (!target) {
    return `unroutable:${unroutableHost}:${sessionId}`
  }
  return `${target.kind === 'local' ? 'local' : `environment:${target.environmentId}`}:${sessionId}`
}
export function findStructuredAgentSessionReadOwner(
  sessionId: string,
  target: RuntimeClientTarget | null,
  unroutableHost = ''
): StructuredAgentSessionReadOwner | undefined {
  return owners.get(structuredReadOwnerKey(sessionId, target, unroutableHost))
}
/** A closed chat no longer needs an unmounted create page or an active reader. */
export function retireStructuredAgentSessionReadOwner(
  sessionId: string,
  target: RuntimeClientTarget | null,
  unroutableHost = ''
): void {
  const key = structuredReadOwnerKey(sessionId, target, unroutableHost)
  const owner = owners.get(key)
  setOwner(key, undefined)
  released.delete(key)
  warmSnapshots.delete(key)
  try {
    owner?.dispose()
  } catch (error) {
    console.warn('[native-chat] retiring a conversation reader failed', error)
  }
}
export function getOrCreateStructuredReadOwner(
  key: string,
  create: (initialSnapshot?: StructuredAgentSessionReadSnapshot) => StructuredAgentSessionReadOwner
): StructuredAgentSessionReadOwner {
  const existing = owners.get(key)
  if (existing) {
    return existing
  }
  const initialSnapshot = warmSnapshots.peek(key)?.snapshot
  warmSnapshots.delete(key)
  const owner = create(initialSnapshot)
  setOwner(key, owner)
  return owner
}
/** Render-phase lookup: never mutates eviction order or registers cold misses until commit adopts the owner. */
export function getOrCreateSpeculativeStructuredReadOwner(
  key: string,
  create: (initialSnapshot?: StructuredAgentSessionReadSnapshot) => StructuredAgentSessionReadOwner
): StructuredAgentSessionReadOwner {
  const existing = owners.get(key)
  if (existing) {
    return existing
  }
  return create(warmSnapshots.peek(key)?.snapshot)
}
/** Returns the canonical live owner for `key`, adopting `owner` if no live owner currently holds `key`. */
function adoptStructuredReadOwner(
  key: string,
  owner: StructuredAgentSessionReadOwner
): StructuredAgentSessionReadOwner {
  const current = owners.get(key)
  if (!current) {
    released.delete(key)
    warmSnapshots.delete(key)
    setOwner(key, owner)
    return owner
  }
  if (current === owner) {
    released.delete(key)
    warmSnapshots.delete(key)
  }
  return current
}
/** Tracks whether another live owner has superseded `getOwner()` for `key` and delegates or adopts cleanly. */
export function createStructuredReadOwnerForwarder(
  key: string,
  getOwner: () => StructuredAgentSessionReadOwner,
  isDisposed: () => boolean
) {
  let replacedBy: StructuredAgentSessionReadOwner | null = null
  const replacement = (): StructuredAgentSessionReadOwner | undefined => {
    if (isDisposed()) {
      return undefined
    }
    const canonical = owners.get(key)
    const self = getOwner()
    if (canonical && canonical !== self) {
      replacedBy = canonical
      return canonical
    }
    return replacedBy ?? undefined
  }
  const whenActive = <T>(
    fallback: () => T,
    forwarded: (canonical: StructuredAgentSessionReadOwner) => T,
    local: () => T
  ): T => {
    if (isDisposed()) {
      return fallback()
    }
    const existing = replacement()
    return existing ? forwarded(existing) : local()
  }
  const onLive = <T>(
    fallback: () => T,
    forwarded: (canonical: StructuredAgentSessionReadOwner) => T,
    local: () => T
  ): T => {
    if (isDisposed()) {
      return fallback()
    }
    const existing = replacement()
    if (existing) {
      return forwarded(existing)
    }
    const self = getOwner()
    const canonical = adoptStructuredReadOwner(key, self)
    if (canonical !== self) {
      replacedBy = canonical
      return forwarded(canonical)
    }
    return local()
  }
  const noop = (): void => {}
  return {
    replacement,
    reset: (): void => {
      replacedBy = null
    },
    whenActive,
    whenActiveVoid: (
      forwarded: (canonical: StructuredAgentSessionReadOwner) => void,
      local: () => void
    ): void => whenActive(noop, forwarded, local),
    onLive,
    onLiveCleanup: (
      forwarded: (canonical: StructuredAgentSessionReadOwner) => () => void,
      local: () => () => void
    ): (() => void) => onLive(() => noop, forwarded, local)
  }
}
/** Trims older parked released owners back to the initial window so scrolled-up chats stay bounded. */
export function enforceParkedReleasedReadOwnerLimit(): void {
  let keptParked = 0
  const entries = [...released.values()]
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const candidate = entries[index]!
    if (!candidate.isParked?.()) {
      continue
    }
    keptParked += 1
    if (keptParked > KEPT_PARKED_RELEASED_READ_OWNERS) {
      candidate.trimReleasedHistory?.()
    }
  }
}
function evictReleasedOwner(oldKey: string, oldOwner: StructuredAgentSessionReadOwner): void {
  released.delete(oldKey)
  if (owners.get(oldKey) !== oldOwner) {
    return
  }
  setOwner(oldKey, undefined)
  try {
    const compact = oldOwner.createWarmSnapshot?.()
    if (compact) {
      admitWarmSnapshot(oldKey, compact)
    }
    if (oldOwner.evict) {
      oldOwner.evict()
    } else {
      oldOwner.dispose()
    }
  } catch (error) {
    console.warn('[native-chat] evicting a released conversation reader failed', error)
  }
}

/** An owner nothing holds any more: kept among the newest released ones when it has a transcript to show. */
export function forgetStructuredReadOwner(
  key: string,
  owner: StructuredAgentSessionReadOwner,
  keepWarm = false
): void {
  if (owners.get(key) !== owner) {
    return
  }
  released.delete(key)
  if (!keepWarm) {
    setOwner(key, undefined)
    return
  }
  released.set(key, owner)
  for (const [oldKey, oldOwner] of released) {
    if (released.size <= KEPT_RELEASED_READ_OWNERS) {
      break
    }
    evictReleasedOwner(oldKey, oldOwner)
  }
  enforceParkedReleasedReadOwnerLimit()
  // Also enforce an aggregate byte ceiling so one or two huge transcripts compact into warmSnapshots immediately.
  const sizes = new Map<string, number>()
  let totalBytes = 0
  for (const [releasedKey, releasedOwner] of released) {
    const bytes = measureWarmReadSnapshot(
      releasedOwner.getSnapshot(),
      MAX_RELEASED_READ_OWNERS_BYTES + 1
    )
    sizes.set(releasedKey, bytes)
    totalBytes += bytes
  }
  for (const [oldKey, oldOwner] of released) {
    if (totalBytes <= MAX_RELEASED_READ_OWNERS_BYTES) {
      break
    }
    evictReleasedOwner(oldKey, oldOwner)
    totalBytes -= sizes.get(oldKey) ?? 0
  }
}
/** Forgets a conversation's owner no view, send or admission holds, such as one a never-shown chat created. */
export function releaseUnusedStructuredReadOwner(
  sessionId: string,
  target: RuntimeClientTarget | null,
  unroutableHost = ''
): void {
  // A retain and release runs the owner's own unused check; a held owner stays.
  owners.get(structuredReadOwnerKey(sessionId, target, unroutableHost))?.retain()()
}
export function resetStructuredAgentSessionReadOwnersForTests(): void {
  for (const owner of owners.values()) {
    owner.dispose()
  }
  owners.clear()
  ownerListeners.clear()
  released.clear()
  warmSnapshots.clear()
}
