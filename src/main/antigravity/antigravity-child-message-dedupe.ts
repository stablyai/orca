// Bounded cross-source deduplication between Antigravity parent transcript echoes and inbox files.

export type ParentDirectiveSource = 'transcript' | 'messages'

type DedupeEntry = { source: ParentDirectiveSource; count: number }

export type ParentMessageDedupe = {
  messages: Map<string, DedupeEntry>
  stopAll: Map<string, DedupeEntry>
}

export type DedupeDirectiveTarget =
  | { kind: 'child-message'; id: string }
  | { kind: 'idle'; id: string }
  | { kind: 'failed'; id: string }
  | { kind: 'stop-all' }
  | { kind: string }

const MAX_DEDUPE_ENTRIES = 256
const MAX_STOP_ALL_DEDUPE_ENTRIES = 64

export const createParentMessageDedupe = (): ParentMessageDedupe => ({
  messages: new Map(),
  stopAll: new Map()
})

export const clearParentMessageDedupe = (dedupe: ParentMessageDedupe): void => {
  dedupe.messages.clear()
  dedupe.stopAll.clear()
}

export const parseIsoTimestampMs = (timestamp?: string): number | undefined => {
  const parsed = timestamp ? Date.parse(timestamp) : Number.NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

function normalizeMessageTimestamp(timestamp?: string): string | undefined {
  const trimmed = timestamp?.trim()
  return trimmed ? trimmed.replace(/\.\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/i, '') : undefined
}

export function messageDirectiveDedupeKey(
  timestamp: string | undefined,
  sender: string | undefined,
  directive: DedupeDirectiveTarget
): string | undefined {
  const normalizedTs = normalizeMessageTimestamp(timestamp)
  const normalizedSender = sender?.trim().toLowerCase()
  if (!normalizedTs || !normalizedSender) {
    return undefined
  }
  if (directive.kind === 'child-message' && 'id' in directive) {
    return `${normalizedTs}|${normalizedSender}|msg:${directive.id}`
  }
  if (directive.kind === 'idle' && 'id' in directive) {
    return `${normalizedTs}|${normalizedSender}|idle:${directive.id}`
  }
  if (directive.kind === 'failed' && 'id' in directive) {
    return `${normalizedTs}|${normalizedSender}|failed:${directive.id}`
  }
  if (directive.kind === 'stop-all') {
    return `${normalizedTs}|${normalizedSender}|stop-all`
  }
  return undefined
}

const dedupeBucket = (dedupe: ParentMessageDedupe, key: string) =>
  key.endsWith('|stop-all')
    ? { map: dedupe.stopAll, max: MAX_STOP_ALL_DEDUPE_ENTRIES }
    : { map: dedupe.messages, max: MAX_DEDUPE_ENTRIES }

export function hasOppositeSourceDedupeCredit(
  dedupe: ParentMessageDedupe,
  source: ParentDirectiveSource,
  key?: string
): boolean {
  if (!key) {
    return false
  }
  const existing = dedupeBucket(dedupe, key).map.get(key)
  return existing !== undefined && existing.source !== source && existing.count > 0
}

export function consumeOrRecordMessageDedupe(
  dedupe: ParentMessageDedupe,
  source: ParentDirectiveSource,
  key?: string
): boolean {
  if (!key) {
    return true
  }
  const { map, max } = dedupeBucket(dedupe, key)
  const existing = map.get(key)
  if (existing && existing.source !== source && existing.count > 0) {
    existing.count -= 1
    if (existing.count <= 0) {
      map.delete(key)
    }
    return false
  }
  map.delete(key)
  map.set(key, { source, count: existing && existing.source === source ? existing.count + 1 : 1 })
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest === undefined) {
      break
    }
    map.delete(oldest)
  }
  return true
}
