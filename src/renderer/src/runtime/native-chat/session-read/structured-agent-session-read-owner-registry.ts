import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'
import { retainedGraphBytes } from './retained-graph-bytes'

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

// Why: a chat you come back to paints its kept transcript at once and resumes from its cursor. Memory, not the number
// of chats, is what keeping them costs, so the ones left longest ago give up older rows first and only then go.
const RELEASED_TRANSCRIPT_BUDGET_BYTES = 8 * 1024 * 1024
/** What each kept chat nothing shows holds, oldest first. */
const releasedBytes = new Map<string, number>()
let releasedTotalBytes = 0

function setReleasedBytes(key: string, bytes: number | undefined): void {
  releasedTotalBytes += (bytes ?? 0) - (releasedBytes.get(key) ?? 0)
  if (bytes === undefined) {
    releasedBytes.delete(key)
  } else {
    releasedBytes.set(key, bytes)
  }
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
  setReleasedBytes(key, undefined)
  try {
    owner?.dispose()
  } catch (error) {
    console.warn('[native-chat] retiring a conversation reader failed', error)
  }
}
export function getOrCreateStructuredReadOwner(
  key: string,
  create: () => StructuredAgentSessionReadOwner
): StructuredAgentSessionReadOwner {
  const existing = owners.get(key)
  if (existing) {
    return existing
  }
  const owner = create()
  setOwner(key, owner)
  return owner
}
/** Render-phase lookup: never mutates eviction order or registers cold misses until commit adopts the owner. */
export function getOrCreateSpeculativeStructuredReadOwner(
  key: string,
  create: () => StructuredAgentSessionReadOwner
): StructuredAgentSessionReadOwner {
  return owners.get(key) ?? create()
}
/** Returns the canonical live owner for `key`, adopting `owner` if no live owner currently holds `key`. */
function adoptStructuredReadOwner(
  key: string,
  owner: StructuredAgentSessionReadOwner
): StructuredAgentSessionReadOwner {
  const current = owners.get(key)
  if (!current) {
    setOwner(key, owner)
    return owner
  }
  if (current === owner) {
    setReleasedBytes(key, undefined)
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
/** An owner nothing holds any more: kept while the budget lasts when it has a transcript to show. */
export function forgetStructuredReadOwner(
  key: string,
  owner: StructuredAgentSessionReadOwner,
  keepWarm = false
): void {
  if (owners.get(key) !== owner) {
    return
  }
  setReleasedBytes(key, undefined)
  if (!keepWarm) {
    setOwner(key, undefined)
    return
  }
  setReleasedBytes(key, retainedGraphBytes(owner.getSnapshot()))
  for (const giveBack of [shortenReleased, dropReleased]) {
    for (const oldKey of releasedBytes.keys()) {
      // The chat just left stays whole, so going straight back never reads again.
      if (releasedTotalBytes <= RELEASED_TRANSCRIPT_BUDGET_BYTES || oldKey === key) {
        break
      }
      giveBack(oldKey)
    }
  }
}

function shortenReleased(key: string): void {
  const owner = owners.get(key)
  if (owner?.trimToLeftPage()) {
    setReleasedBytes(key, retainedGraphBytes(owner.getSnapshot()))
  }
}

function dropReleased(key: string): void {
  const owner = owners.get(key)
  setReleasedBytes(key, undefined)
  setOwner(key, undefined)
  try {
    owner?.evict()
  } catch (error) {
    console.warn('[native-chat] evicting a released conversation reader failed', error)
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
  releasedBytes.clear()
  releasedTotalBytes = 0
}
