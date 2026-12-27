// Pure state-record helpers, eligibility checks, and lookup budget for main-chat recovery.
import type { Bot } from '../../shared/bot-types'
import { localGroupAllowed, localSenderRole } from '../local-connectors/sender-role'
import type { LarkAppCredential } from './lark-credential-store'
import { effectiveLarkGroupReplyMode, resolveLarkGroupThread } from './lark-group-reply-mode'
import { isLarkAddressedToOther, larkConversationExternalId } from './lark-message-text'
import type { LarkStateStore, LarkThreadRecord } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export const isMainChatRecord = (t: Pick<LarkThreadRecord, 'replyMode' | 'threadId'>): boolean =>
  effectiveLarkGroupReplyMode(t.replyMode, t.threadId) === 'main_chat'

export const hasExactParentBinding = (
  stateStore: LarkStateStore,
  appId: string,
  parentId?: string
): boolean =>
  Boolean(
    parentId &&
    (stateStore.findThread(appId, { replyMessageId: parentId }) ||
      stateStore.findThread(appId, { threadId: parentId }))
  )

export function canRecoverMainChatParent(
  bot: Pick<Bot, 'paused' | 'members'> | null | undefined,
  app: Pick<LarkAppCredential, 'appId' | 'botId' | 'botOpenId' | 'ownerOpenId'>,
  event: LarkInboundMessageEvent,
  mentionedBot: boolean,
  getApp?: (appId: string) => Pick<LarkAppCredential, 'botId'> | null
): boolean {
  if (
    !bot ||
    bot.paused ||
    (!mentionedBot && isLarkAddressedToOther(event.mentions, app.botOpenId))
  ) {
    return false
  }
  if (event.senderType !== 'user') {
    if (!mentionedBot) {
      return false
    }
    if (event.writtenFor) {
      if (getApp?.(event.writtenFor.appId)?.botId === app.botId) {
        return false
      }
      return (
        localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, event.writtenFor.openId) !==
          null || localGroupAllowed(bot, 'lark', app.appId, event.chatId)
      )
    }
    return localSenderRole(bot, 'lark', app.appId, null, event.senderOpenId) !== null
  }
  return (
    localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, event.senderOpenId) !== null ||
    (mentionedBot && localGroupAllowed(bot, 'lark', app.appId, event.chatId))
  )
}

type LarkThreadPendingPreview = {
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

/** Leaves a failed automation-opened thread unclaimed so people's replies do not wake the bot. */
export function openGroupThread(
  deps: { hasChat?: (externalId: string) => boolean },
  thread: (LarkThreadRecord & { openedByRun?: boolean }) | null
): LarkThreadRecord | null {
  return thread?.openedByRun &&
    !deps.hasChat?.(larkConversationExternalId(thread.appId, thread.threadId))
    ? null
    : thread
}

export function buildLarkThreadContext(
  deps: { stateStore: LarkStateStore; hasChat?: (externalId: string) => boolean },
  appId: string,
  event: Pick<LarkInboundMessageEvent, 'chatId' | 'threadId' | 'parentId' | 'rootId'>,
  isGroup: boolean,
  fallbackThread: LarkThreadRecord | null
): {
  active: LarkThreadRecord | null
  place: { kind: 'group' | 'dm'; chatId: string; threadId?: string; externalId?: string }
} {
  const active = isGroup
    ? openGroupThread(deps, resolveLarkGroupThread(deps, appId, event, fallbackThread))
    : null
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

export function planGroupRecovery(params: {
  stateStore: LarkStateStore
  bot: Pick<Bot, 'paused' | 'members'> | null | undefined
  app: Pick<LarkAppCredential, 'appId' | 'botId' | 'botOpenId' | 'ownerOpenId'>
  event: LarkInboundMessageEvent
  mentionedBot: boolean
  pending: (id?: string) => string | undefined
  existingNow?: string
  hasResolver: boolean
  activeOpenings?: ReadonlySet<Promise<void>>
  hasAsking: boolean
  getApp?: (appId: string) => Pick<LarkAppCredential, 'botId'> | null
}): {
  eligible: boolean
  resolveBotAsker: boolean
  waitForOpenings?: readonly Promise<void>[]
  needsRecoveryNow: boolean
  trackOpening: boolean
  trackDelegatedOpening: boolean
  hasMainChatInGroup: () => boolean
} {
  const {
    stateStore,
    bot,
    app,
    event,
    mentionedBot,
    pending,
    existingNow,
    hasResolver,
    activeOpenings,
    hasAsking,
    getApp
  } = params
  const { appId, threadId } = event
  const unboundOpening =
    !threadId && !existingNow && !pending(event.parentId) && !pending(event.rootId)
  // Root-only matches must not suppress parent recovery when parentId itself is unrecorded.
  const parentUnboundNow = Boolean(
    !threadId &&
    event.parentId &&
    !hasExactParentBinding(stateStore, appId, event.parentId) &&
    !pending(event.parentId)
  )
  const eligible = canRecoverMainChatParent(bot, app, event, mentionedBot, getApp)
  const hasMainChatInGroup = (): boolean =>
    stateStore
      .listThreadsForApp(appId)
      .some((t) => t.chatId === event.chatId && isMainChatRecord(t))
  const hasOpening = Boolean(activeOpenings && activeOpenings.size > 0)
  const canLookup = Boolean(hasResolver && hasMainChatInGroup())
  const resolveBotAsker = Boolean(
    event.senderType !== 'user' &&
    hasAsking &&
    mentionedBot &&
    parentUnboundNow &&
    bot &&
    !bot.paused &&
    (hasOpening || canLookup)
  )
  const mayRecover = eligible || resolveBotAsker
  const trackDelegatedOpening = Boolean(
    unboundOpening && mentionedBot && event.senderType !== 'user' && hasAsking && bot && !bot.paused
  )
  return {
    eligible,
    resolveBotAsker,
    waitForOpenings:
      parentUnboundNow && mayRecover && hasOpening ? [...activeOpenings!] : undefined,
    needsRecoveryNow: Boolean(parentUnboundNow && mayRecover && canLookup),
    trackOpening: Boolean(unboundOpening && mentionedBot && eligible && !trackDelegatedOpening),
    trackDelegatedOpening,
    hasMainChatInGroup
  }
}
