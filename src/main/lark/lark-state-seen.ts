// Seen-message dedupe (7-day TTL), latest-inbound timestamps, and seen-person directory helpers.
import { capForApp, listForApp, pairKey, type LarkSeenPerson } from './lark-state-codec'

export const LARK_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const PRUNE_EVERY_INSERTS = 100
export const MAX_SEEN_PEOPLE_PER_APP = 2_000
export const MAX_SEEN_MESSAGES = 50_000

export type LarkSeenMessage = { appId: string; messageId: string; seenAt: number }

export function markLarkMessageSeen(
  messages: Map<string, LarkSeenMessage>,
  insertState: { insertsSincePrune: number },
  appId: string,
  messageId: string,
  now: number,
  persist: () => void,
  prune: (now: number) => number
): boolean {
  const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
  const key = pairKey(appId, messageId)
  const existing = messages.get(key)
  if (existing && existing.seenAt >= cutoff) {
    return false
  }
  messages.delete(key)
  messages.set(key, { appId, messageId, seenAt: now })
  while (messages.size > MAX_SEEN_MESSAGES) {
    messages.delete(messages.keys().next().value!)
  }
  insertState.insertsSincePrune += 1
  persist()
  if (insertState.insertsSincePrune >= PRUNE_EVERY_INSERTS) {
    insertState.insertsSincePrune = 0
    prune(now)
  }
  return true
}

export function latestLarkInboundAt(
  messages: Iterable<LarkSeenMessage>,
  appId: string
): number | undefined {
  let latest: number | undefined
  for (const entry of messages) {
    if (entry.appId === appId && (latest === undefined || entry.seenAt > latest)) {
      latest = entry.seenAt
    }
  }
  return latest
}

export function pruneLarkSeenMessages(
  messages: Map<string, LarkSeenMessage>,
  now: number,
  persist: () => void
): number {
  const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
  let removed = 0
  for (const [key, entry] of messages) {
    if (entry.seenAt < cutoff) {
      messages.delete(key)
      removed += 1
    }
  }
  if (removed > 0) {
    persist()
  }
  return removed
}

export function recordLarkSeenPerson(
  people: Map<string, LarkSeenPerson>,
  appId: string,
  openId: string,
  name: string,
  now: number,
  persist: () => void
): void {
  const key = pairKey(appId, openId)
  const existing = people.get(key)
  people.set(key, {
    appId,
    openId,
    name: name !== '' ? name : (existing?.name ?? ''),
    lastSeenAt: now
  })
  capForApp(people, appId, MAX_SEEN_PEOPLE_PER_APP, (person) => person.lastSeenAt)
  persist()
}

export function listLarkSeenPeople(
  people: Iterable<LarkSeenPerson>,
  appId: string
): LarkSeenPerson[] {
  return listForApp(people, appId, (entry) => entry.lastSeenAt)
}
