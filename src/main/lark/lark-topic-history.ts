// Bounded Feishu/Lark group-topic history reader.
import { botMemberSource } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { localSenderRole } from '../external-conversations/local-connector-admission'
import {
  asLarkRecord,
  asLarkString,
  isLarkPermissionPendingError,
  LarkApiError
} from './lark-http-transport'
import { extractLarkMessageText } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import {
  clipTopicText,
  getLarkSentReply,
  loadChatMembersCached,
  type LarkMemberCache
} from './lark-topic-turn'

export const TOPIC_HISTORY_MAX_MESSAGES = 20
export const TOPIC_HISTORY_TIMEOUT_MS = 2_000
const PAGE_SIZE = 50
const MAX_PAGES = 4

export type LarkTopicWatermark = { messageId: string; createTime?: string }
export type LarkTopicHistoryResult =
  | { status: 'ok'; items: ConnectorContextItem[]; senderName?: string }
  | {
      status: 'failed'
      reason: 'permission' | 'rate_limit' | 'timeout' | 'network'
      error: unknown
    }

type HistoryDeps = {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  memberCache: LarkMemberCache
  watermark?: LarkTopicWatermark
  resolveLocalBotName?: (appId: string) => string | undefined
  timeoutMs?: number
  now?: () => number
}

const parseMs = (v?: string): number | undefined =>
  v && Number.isFinite(Number(v)) ? Number(v) : undefined

/** Extracts readable text from a Feishu history interactive card payload (title + text nodes), else "[card]". */
export function extractLarkCardText(content: string | undefined): string {
  try {
    const parsed = content ? asLarkRecord(JSON.parse(content)) : null
    if (!parsed) {
      return '[card]'
    }
    const nodeText = (n: unknown): string => {
      const r = asLarkRecord(n)
      return r?.tag === 'text' || r?.tag === 'a'
        ? (asLarkString(r.text) ?? '')
        : r?.tag === 'markdown'
          ? (asLarkString(r.content) ?? '')
          : ''
    }
    const rows = Array.isArray(parsed.elements)
      ? parsed.elements
          .map((r) => (Array.isArray(r) ? r.map(nodeText).join('') : nodeText(r)).trim())
          .filter(Boolean)
      : []
    return (
      [asLarkString(parsed.title)?.trim(), ...rows].filter(Boolean).join('\n').trim() || '[card]'
    )
  } catch {
    return '[card]'
  }
}

function formatLarkHistoryMessage(
  msg: LarkListedMessage,
  stateStore: LarkStateStore
): string | null {
  if (msg.msgType === 'interactive') {
    const local =
      msg.senderType !== 'user' ? getLarkSentReply(stateStore, msg.messageId) : undefined
    return clipTopicText(local || extractLarkCardText(msg.bodyContent))
  }
  const mentions = msg.mentions ?? []
  let text = extractLarkMessageText(msg.msgType, msg.bodyContent ?? '', mentions)
  if (!text) {
    return null
  }
  for (const m of mentions) {
    if (m.name) {
      const esc = m.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      text = text.replace(new RegExp(`${esc}(?![A-Za-z0-9_])`, 'g'), `@${m.name}`)
    }
  }
  text = text.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
  return text ? clipTopicText(text) : null
}

export async function readLarkTopicHistory(deps: HistoryDeps): Promise<LarkTopicHistoryResult> {
  const timeoutMs = deps.timeoutMs ?? TOPIC_HISTORY_TIMEOUT_MS
  const now = (deps.now ?? Date.now)()
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      reject(new Error('lark_topic_history_timeout'))
    }, timeoutMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([fetchHistory(deps, now, timeoutMs, controller.signal), deadline])
  } catch (error) {
    const reason =
      timedOut || (error instanceof Error && error.name === 'AbortError')
        ? 'timeout'
        : isLarkPermissionPendingError(error) ||
            (error instanceof LarkApiError && error.httpStatus === 403)
          ? 'permission'
          : error instanceof LarkApiError && (error.httpStatus === 429 || error.code === 99991400)
            ? 'rate_limit'
            : 'network'
    return { status: 'failed', reason, error }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchHistory(
  deps: HistoryDeps,
  now: number,
  timeoutMs: number,
  signal: AbortSignal
): Promise<{ status: 'ok'; items: ConnectorContextItem[]; senderName?: string }> {
  const { client, routed, stateStore, memberCache, watermark } = deps
  const { app, bot, event } = routed
  const reqOpts = {
    containerId: event.threadId!,
    containerIdType: 'thread' as const,
    signal,
    timeoutMs,
    maxRateLimitRetries: 0
  }
  const currentMs = parseMs(event.createTime)
  const wmMs = parseMs(watermark?.createTime)
  const desc: LarkListedMessage[] = []
  const seen = new Set<string>()
  let pageToken: string | undefined
  let hasMore = false
  let reachedWm = false

  for (let i = 0; i < (watermark ? MAX_PAGES : 1); i += 1) {
    const page = await client.listMessages({
      ...reqOpts,
      sortType: 'ByCreateTimeDesc',
      pageSize: PAGE_SIZE,
      pageToken
    })
    for (const item of page.items) {
      if (!seen.has(item.messageId)) {
        seen.add(item.messageId)
        desc.push(item)
      }
      if (watermark && item.messageId === watermark.messageId) {
        reachedWm = true
      }
    }
    hasMore = page.hasMore && Boolean(page.pageToken)
    pageToken = page.pageToken
    const oldestMs = parseMs(page.items.at(-1)?.createTime)
    if (wmMs !== undefined && oldestMs !== undefined && oldestMs < wmMs) {
      reachedWm = true
    }
    if (!hasMore || reachedWm) {
      break
    }
  }

  let fetchedRoot: LarkListedMessage | undefined
  if (!watermark && hasMore && !signal.aborted) {
    const asc = await client.listMessages({ ...reqOpts, sortType: 'ByCreateTimeAsc', pageSize: 2 })
    fetchedRoot =
      (event.rootId ? asc.items.find((m) => m.messageId === event.rootId) : undefined) ??
      asc.items[0]
  }

  const chrono = desc.toReversed()
  const curIdx = chrono.findIndex((m) => m.messageId === event.messageId)
  const beforeCur =
    curIdx !== -1
      ? chrono.slice(0, curIdx)
      : chrono.filter(
          (m) =>
            m.messageId !== event.messageId &&
            (currentMs === undefined || (parseMs(m.createTime) ?? -Infinity) <= currentMs)
        )
  const prepare = (msg: LarkListedMessage) => {
    const own =
      msg.senderId &&
      (msg.senderId === app.appId || (app.botOpenId && msg.senderId === app.botOpenId))
    if (msg.deleted || msg.messageId === event.messageId || own) {
      return null
    }
    const text = formatLarkHistoryMessage(msg, stateStore)
    return text ? { msg, text } : null
  }
  const toEntries = (list: LarkListedMessage[]) =>
    list.flatMap((m) => {
      const entry = prepare(m)
      return entry ? [entry] : []
    })

  let selected: { msg: LarkListedMessage; text: string }[]
  let leadMore = false
  let rootMore = false
  if (watermark) {
    const wmIdx = beforeCur.findIndex((m) => m.messageId === watermark.messageId)
    const afterWm =
      wmIdx !== -1
        ? beforeCur.slice(wmIdx + 1)
        : wmMs !== undefined
          ? beforeCur.filter((m) => (parseMs(m.createTime) ?? -Infinity) > wmMs)
          : beforeCur
    const eligible = toEntries(afterWm)
    selected = eligible.slice(-TOPIC_HISTORY_MAX_MESSAGES)
    leadMore = eligible.length > TOPIC_HISTORY_MAX_MESSAGES || (!reachedWm && hasMore)
  } else {
    const eligible = toEntries(beforeCur)
    const rootMsg =
      fetchedRoot ??
      (event.rootId ? beforeCur.find((m) => m.messageId === event.rootId) : undefined) ??
      beforeCur[0]
    const rootEntry = rootMsg ? prepare(rootMsg) : null
    if (!hasMore && eligible.length <= TOPIC_HISTORY_MAX_MESSAGES) {
      selected = eligible
    } else if (rootEntry) {
      const rest = eligible.filter((e) => e.msg.messageId !== rootEntry.msg.messageId)
      const tail = rest.slice(-(TOPIC_HISTORY_MAX_MESSAGES - 1))
      selected = [rootEntry, ...tail]
      rootMore = hasMore || rest.length > tail.length
    } else {
      selected = eligible.slice(-TOPIC_HISTORY_MAX_MESSAGES)
      leadMore = hasMore || eligible.length > selected.length
    }
  }

  const knownNames = new Map<string, string>()
  const addName = (id?: string, name?: string) => {
    if (id && name && name !== id && !knownNames.has(id)) {
      knownNames.set(id, name)
    }
  }
  addName(app.ownerOpenId, app.ownerName)
  bot.members
    .filter((m) => botMemberSource(m) === 'lark' && m.workspaceId === app.appId)
    .forEach((m) => addName(m.id, m.name))
  stateStore.listSeenPeople(app.appId).forEach((p) => addName(p.openId, p.name))
  ;[
    ...event.mentions,
    ...[...desc, ...(fetchedRoot ? [fetchedRoot] : [])].flatMap((x) => x.mentions ?? [])
  ].forEach((m) => addName(m.openId, m.name))
  const localHuman = (id: string) => knownNames.get(id)
  const humanIds = [
    event.senderOpenId,
    ...selected.flatMap((e) =>
      e.msg.senderType === 'user' && e.msg.senderId ? [e.msg.senderId] : []
    )
  ]
  const fetchedMembers =
    humanIds.some((id) => !localHuman(id)) && !signal.aborted
      ? await loadChatMembersCached(memberCache, client, app.appId, event.chatId, now, {
          signal,
          timeoutMs
        })
      : undefined
  const humanName = (id: string) => {
    const n = localHuman(id) ?? fetchedMembers?.get(id)
    return n && n !== id ? n : undefined
  }

  const items: ConnectorContextItem[] = leadMore ? [{ kind: 'more' }] : []
  selected.forEach(({ msg, text }, idx) => {
    const id = msg.senderId ?? ''
    if (msg.senderType !== 'user') {
      const botName = id ? (deps.resolveLocalBotName?.(id) ?? knownNames.get(id)) : undefined
      items.push({ kind: 'bot', ...(botName && botName !== id ? { name: botName } : {}), text })
    } else {
      const role = id ? localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, id) : null
      const name = id ? humanName(id) : undefined
      items.push({
        kind: role ? 'earlier' : 'no_access',
        userId: id || 'unknown',
        ...(name ? { name } : {}),
        text
      })
    }
    if (rootMore && idx === 0) {
      items.push({ kind: 'more' })
    }
  })

  return { status: 'ok', items, senderName: humanName(event.senderOpenId) }
}
