import type { MessageType } from '../orchestration-records'
import { compareMailQueuePosition, type MailQueuePosition } from './message-priority-order'

export type CachedAudienceEntry = MailQueuePosition & {
  id: string
  type: MessageType
}

export type AudienceBucket = {
  entries: Map<string, CachedAudienceEntry>
  byType: Map<MessageType, Map<string, CachedAudienceEntry>>
  last: CachedAudienceEntry | null
  dirtyOrder: boolean
}

export function createEmptyBucket(): AudienceBucket {
  return { entries: new Map(), byType: new Map(), last: null, dirtyOrder: false }
}

export function appendToBucket(bucket: AudienceBucket, entry: CachedAudienceEntry): void {
  if (bucket.last && compareMailQueuePosition(entry, bucket.last) < 0) {
    bucket.dirtyOrder = true
  } else {
    bucket.last = entry
  }
  bucket.entries.set(entry.id, entry)
  let typed = bucket.byType.get(entry.type)
  if (!typed) {
    typed = new Map()
    bucket.byType.set(entry.type, typed)
  }
  typed.set(entry.id, entry)
}

/** Sort once before reading if out-of-order inserts occurred (e.g. after a typed peek, routed or high-priority mail). */
export function ensureAudienceBucketOrdered(bucket: AudienceBucket): void {
  if (!bucket.dirtyOrder) {
    return
  }
  const sorted = [...bucket.entries.values()].toSorted(compareMailQueuePosition)
  bucket.entries.clear()
  bucket.byType.clear()
  bucket.last = null
  bucket.dirtyOrder = false
  for (const item of sorted) {
    appendToBucket(bucket, item)
  }
}
