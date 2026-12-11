import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'

const owners = new Map<string, StructuredAgentSessionReadOwner>()
// Why: reopening a chat soon after its view was released paints this kept transcript at once and resumes from its
// cursor, instead of re-reading history behind a spinner. Only the newest few are kept, so memory stays bounded.
export const KEPT_RELEASED_READ_OWNERS = 16
const released = new Map<string, StructuredAgentSessionReadOwner>()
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
  for (const [oldKey, oldOwner] of released) {
    if (released.size <= KEPT_RELEASED_READ_OWNERS) {
      break
    }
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
