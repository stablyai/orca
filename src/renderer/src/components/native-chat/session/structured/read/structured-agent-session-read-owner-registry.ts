import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'

const owners = new Map<string, StructuredAgentSessionReadOwner>()
// Why: reopening a chat soon after its view was released paints this kept transcript at once and resumes from its
// cursor, instead of re-reading history behind a spinner. Only the newest few are kept, so memory stays bounded.
export const KEPT_RELEASED_READ_OWNERS = 16
const MIN_KEPT_RELEASED_READ_OWNERS = 4
// Cap retained released transcripts (~16 MB UTF-16) while always keeping the 4 most recent chats warm.
const MAX_RELEASED_READ_OWNER_CHARS = 8 * 1024 * 1024
const released = new Map<string, StructuredAgentSessionReadOwner>()

function estimatePayloadChars(value: unknown): number {
  if (typeof value === 'string') {
    return value.length
  }
  if (Array.isArray(value)) {
    let total = 0
    for (const entry of value) {
      total += estimatePayloadChars(entry)
    }
    return total
  }
  if (value && typeof value === 'object') {
    let total = 0
    for (const prop of Object.values(value)) {
      if (typeof prop === 'string') {
        total += prop.length
      } else if (
        prop &&
        typeof prop === 'object' &&
        'head' in prop &&
        typeof prop.head === 'string'
      ) {
        total += prop.head.length
      } else if (Array.isArray(prop)) {
        total += estimatePayloadChars(prop)
      }
    }
    return total
  }
  return 0
}

function estimateReleasedOwnerChars(owner: StructuredAgentSessionReadOwner): number {
  if (typeof owner.getSnapshot !== 'function') {
    return 0
  }
  const items = owner.getSnapshot()?.state?.items
  if (!Array.isArray(items)) {
    return 0
  }
  let chars = 0
  for (const item of items) {
    chars += estimatePayloadChars(item)
  }
  return chars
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
  owners.delete(key)
  released.delete(key)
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
  owners.set(key, owner)
  return owner
}
/** A held owner names its key again once its last holders released it, never over a live one. */
export function adoptStructuredReadOwner(
  key: string,
  owner: StructuredAgentSessionReadOwner
): void {
  if (!owners.has(key)) {
    owners.set(key, owner)
  }
  if (owners.get(key) === owner) {
    released.delete(key)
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
    owners.delete(key)
    return
  }
  released.set(key, owner)
  let totalChars = 0
  for (const releasedOwner of released.values()) {
    totalChars += estimateReleasedOwnerChars(releasedOwner)
  }
  for (const [oldKey, oldOwner] of released) {
    const overCount = released.size > KEPT_RELEASED_READ_OWNERS
    const overBudget =
      released.size > MIN_KEPT_RELEASED_READ_OWNERS && totalChars > MAX_RELEASED_READ_OWNER_CHARS
    if (!overCount && !overBudget) {
      break
    }
    totalChars -= estimateReleasedOwnerChars(oldOwner)
    released.delete(oldKey)
    if (owners.get(oldKey) === oldOwner) {
      owners.delete(oldKey)
    }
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
  released.clear()
}
