// Pure state-record helpers and isolated per-chat/per-app lookup budget for main-chat recovery.
import type { LarkThreadRecord } from './lark-state-store'

export type LarkThreadPendingPreview = {
  readonly cardMessageId?: string
  readonly fileKey: string
}

const PARENT_LOOKUP_WINDOW_MS = 60_000
const MAX_PARENT_LOOKUPS_PER_CHAT_WINDOW = 10
const MAX_PARENT_LOOKUPS_PER_APP_WINDOW = 50
const MAX_BUDGET_BUCKETS = 500

export function applyThreadHandledRecord(
  existing: LarkThreadRecord,
  createTime: string | null | undefined,
  now: number,
  reset: boolean
): LarkThreadRecord | null {
  if (createTime === null) {
    if (!existing.lastHandledCreateTime) {
      return null
    }
    const { lastHandledCreateTime: _cleared, ...rest } = existing
    return { ...rest, updatedAt: now }
  }
  const nextMs = createTime?.trim() ? Number(createTime) : Number.NaN
  if (!Number.isFinite(nextMs)) {
    return null
  }
  const prev = existing.lastHandledCreateTime
  return {
    ...existing,
    updatedAt: now,
    lastHandledCreateTime: !reset && prev && Number(prev) > nextMs ? prev : createTime
  }
}

export function setThreadPendingPreviewRecord(
  existing: LarkThreadRecord,
  deliveryId: string,
  preview: LarkThreadPendingPreview | null,
  now: number
): LarkThreadRecord | null {
  const prev = existing.pendingPreviews
  if (!preview) {
    if (!prev || !(deliveryId in prev)) {
      return null
    }
    const { [deliveryId]: _removed, ...rest } = prev
    const { pendingPreviews: _old, ...base } = existing
    return Object.keys(rest).length > 0
      ? { ...base, pendingPreviews: rest, updatedAt: now }
      : { ...base, updatedAt: now }
  }
  const cur = prev?.[deliveryId]
  if (cur && cur.fileKey === preview.fileKey && cur.cardMessageId === preview.cardMessageId) {
    return null
  }
  const nextEntry: LarkThreadPendingPreview = {
    ...(preview.cardMessageId ? { cardMessageId: preview.cardMessageId } : {}),
    fileKey: preview.fileKey
  }
  return { ...existing, pendingPreviews: { ...prev, [deliveryId]: nextEntry }, updatedAt: now }
}

/** Isolates parent-lookup bursts per chat (10/60s) while capping aggregate app calls (50/60s). */
export function createParentLookupBudget(
  now: () => number
): (appId: string, chatId: string) => boolean {
  const perChat = new Map<string, number[]>()
  const perApp = new Map<string, number[]>()

  const readRecent = (map: Map<string, number[]>, key: string, cutoff: number): number[] => {
    const recent = (map.get(key) ?? []).filter((t) => t > cutoff)
    if (recent.length === 0) {
      map.delete(key)
    } else {
      map.delete(key)
      map.set(key, recent)
    }
    return recent
  }

  const record = (map: Map<string, number[]>, key: string, recent: number[], ts: number): void => {
    recent.push(ts)
    map.delete(key)
    map.set(key, recent)
    if (map.size > MAX_BUDGET_BUCKETS) {
      map.delete(map.keys().next().value!)
    }
  }

  return (appId, chatId) => {
    const ts = now()
    const cutoff = ts - PARENT_LOOKUP_WINDOW_MS
    const chatKey = `${appId}\0${chatId}`
    const chatRecent = readRecent(perChat, chatKey, cutoff)
    if (chatRecent.length >= MAX_PARENT_LOOKUPS_PER_CHAT_WINDOW) {
      return false
    }
    const appRecent = readRecent(perApp, appId, cutoff)
    if (appRecent.length >= MAX_PARENT_LOOKUPS_PER_APP_WINDOW) {
      return false
    }
    record(perChat, chatKey, chatRecent, ts)
    record(perApp, appId, appRecent, ts)
    return true
  }
}

/** Tracks an in-flight unthreaded group opening per chat until its dispatch settles. */
export function registerChatOpening(
  openingsMap: Map<string, Set<Promise<void>>>,
  chatKey: string
): () => void {
  const { promise: openingDone, resolve } = Promise.withResolvers<void>()
  let set = openingsMap.get(chatKey)
  if (!set) {
    set = new Set()
    openingsMap.set(chatKey, set)
  }
  set.add(openingDone)
  return () => {
    set.delete(openingDone)
    if (set.size === 0 && openingsMap.get(chatKey) === set) {
      openingsMap.delete(chatKey)
    }
    resolve()
  }
}
