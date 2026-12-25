// Pure state-record helpers and isolated per-chat/per-app lookup budget for main-chat recovery.
import { resolveLarkGroupThread } from './lark-group-reply-mode'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkStateStore, LarkThreadRecord } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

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
      map.set(key, recent)
    }
    return recent
  }

  const sweepExpired = (map: Map<string, number[]>, cutoff: number): void => {
    for (const [k, list] of map) {
      const live = list.filter((t) => t > cutoff)
      if (live.length === 0) {
        map.delete(k)
      } else if (live.length !== list.length) {
        map.set(k, live)
      }
    }
  }

  const ensureSlot = (map: Map<string, number[]>, key: string, cutoff: number): boolean => {
    if (map.has(key) || map.size < MAX_BUDGET_BUCKETS) {
      return true
    }
    sweepExpired(map, cutoff)
    return map.size < MAX_BUDGET_BUCKETS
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
    if (!ensureSlot(perChat, chatKey, cutoff) || !ensureSlot(perApp, appId, cutoff)) {
      return false
    }
    chatRecent.push(ts)
    perChat.set(chatKey, chatRecent)
    appRecent.push(ts)
    perApp.set(appId, appRecent)
    return true
  }
}

export function buildLarkThreadContext(
  deps: { stateStore: LarkStateStore },
  appId: string,
  event: Pick<LarkInboundMessageEvent, 'chatId' | 'threadId' | 'parentId' | 'rootId'>,
  isGroup: boolean,
  fallbackThread: LarkThreadRecord | null
): {
  active: LarkThreadRecord | null
  place: { kind: 'group' | 'dm'; chatId: string; threadId?: string; externalId?: string }
} {
  const active = isGroup ? resolveLarkGroupThread(deps, appId, event, fallbackThread) : null
  const muteThreadId = isGroup ? (active?.threadId ?? event.threadId ?? event.rootId) : undefined
  return {
    active,
    place: {
      kind: isGroup ? 'group' : 'dm',
      chatId: event.chatId,
      threadId: active?.threadId,
      externalId: muteThreadId ? larkConversationExternalId(appId, muteThreadId) : undefined
    }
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
