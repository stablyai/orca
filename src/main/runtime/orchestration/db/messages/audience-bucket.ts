import type { MessageType } from '../orchestration-records'

export type CachedAudienceEntry = {
  id: string
  sequence: number
  type: MessageType
}

export type AudienceBucket = {
  entries: Map<string, CachedAudienceEntry>
  byType: Map<MessageType, Map<string, CachedAudienceEntry>>
  maxSequence: number
  dirtyOrder: boolean
}

export function createEmptyBucket(): AudienceBucket {
  return { entries: new Map(), byType: new Map(), maxSequence: -1, dirtyOrder: false }
}

export function appendToBucket(bucket: AudienceBucket, entry: CachedAudienceEntry): void {
  if (entry.sequence < bucket.maxSequence) {
    bucket.dirtyOrder = true
  } else {
    bucket.maxSequence = entry.sequence
  }
  bucket.entries.set(entry.id, entry)
  let typed = bucket.byType.get(entry.type)
  if (!typed) {
    typed = new Map()
    bucket.byType.set(entry.type, typed)
  }
  typed.set(entry.id, entry)
}

/** Sort once before reading if out-of-order inserts occurred (e.g. after a typed peek or routed mail). */
export function ensureAudienceBucketOrdered(bucket: AudienceBucket): void {
  if (!bucket.dirtyOrder) {
    return
  }
  const sorted = [...bucket.entries.values()].toSorted((a, b) => a.sequence - b.sequence)
  bucket.entries.clear()
  bucket.byType.clear()
  bucket.maxSequence = -1
  bucket.dirtyOrder = false
  for (const item of sorted) {
    appendToBucket(bucket, item)
  }
}
