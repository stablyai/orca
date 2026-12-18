// Bounded Feishu/Lark group-topic history reader.
import { botMemberSource } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { localSenderRole } from '../local-connectors/admission'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import {
  clearLarkHistoryMergeForwardRetries,
  expandLarkHistoryMergeForwards
} from './lark-merge-forward-history'
import { extractLarkMessageText } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'

export const TOPIC_HISTORY_MAX_MESSAGES = 20
export const TOPIC_HISTORY_TIMEOUT_MS = 2_000
export const TOPIC_HISTORY_MAX_MESSAGE_CHARS = 2_000
const PAGE_SIZE = 50
const MAX_SENT_REPLIES = 500
const MAX_MEMBER_PAGES = 5
const MAX_HISTORY_MERGE_FORWARDS = 3

const sentReplies = new Map<string, string>()
const chatMembers = new Map<string, Promise<Map<string, string>>>()

export const clipTopicText = (text: string): string => {
  const s = text.trim()
  return s.length <= TOPIC_HISTORY_MAX_MESSAGE_CHARS
    ? s
    : `${s.slice(0, TOPIC_HISTORY_MAX_MESSAGE_CHARS).trimEnd()}…`
}

export function recordLarkSentReply(messageId: string | undefined, text: string): void {
  const clipped = messageId ? clipTopicText(text) : ''
  if (!messageId || !clipped) {
    return
  }
  sentReplies.delete(messageId)
  sentReplies.set(messageId, clipped)
  if (sentReplies.size > MAX_SENT_REPLIES) {
    sentReplies.delete(sentReplies.keys().next().value!)
  }
}

export function clearLarkTopicHistoryCache(appId?: string): void {
  clearLarkHistoryMergeForwardRetries(appId)
  if (!appId) {
    sentReplies.clear()
    chatMembers.clear()
    return
  }
  for (const key of chatMembers.keys()) {
    if (key.startsWith(`${appId}:`)) {
      chatMembers.delete(key)
    }
  }
}

function loadChatMembers(
  client: LarkRestClient,
  appId: string,
  chatId: string
): Promise<Map<string, string>> {
  const key = `${appId}:${chatId}`
  const existing = chatMembers.get(key)
  if (existing) {
    return existing
  }
  const fetchAll = async () => {
    const result = new Map<string, string>()
    let pageToken: string | undefined
    try {
      for (let page = 0; page < MAX_MEMBER_PAGES; page += 1) {
        const res = await client.listChatMembers(chatId, {
          pageSize: 100,
          pageToken,
          maxRateLimitRetries: 0
        })
        for (const m of res.items) {
          if (m.name && m.name !== m.openId) {
            result.set(m.openId, m.name)
          }
        }
        if (!res.hasMore || !res.pageToken) {
          return { result, incomplete: false }
        }
        pageToken = res.pageToken
      }
      return { result, incomplete: false }
    } catch {
      return { result, incomplete: true }
    }
  }
  const pending: Promise<Map<string, string>> = fetchAll().then(({ result, incomplete }) => {
    if (incomplete && chatMembers.get(key) === pending) {
      chatMembers.delete(key)
    }
    return result
  })
  chatMembers.set(key, pending)
  return pending
}

export type LarkTopicHistoryOk = {
  status: 'ok'
  items: ConnectorContextItem[]
  senderName?: string
  incompleteExpansion?: boolean
  commitExpansionState?: () => void
}
export type LarkTopicHistoryResult = LarkTopicHistoryOk | { status: 'failed'; error: unknown }

type HistoryDeps = {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  watermarkCreateTime?: string
  ignoreWatermark?: boolean
  resolveLocalBotName?: (appId: string) => string | undefined
  timeoutMs?: number
  signal?: AbortSignal
}

const parseMs = (v?: string): number | undefined =>
  v && Number.isFinite(Number(v)) ? Number(v) : undefined

/** Returns a Feishu history interactive card's title, else "[card]". */
function extractCardTitle(content: string | undefined): string {
  try {
    const parsed = content ? asLarkRecord(JSON.parse(content)) : null
    return asLarkString(parsed?.title)?.trim() || '[card]'
  } catch {
    return '[card]'
  }
}

function formatHistoryMessage(msg: LarkListedMessage): string | null {
  if (msg.msgType === 'interactive') {
    const local = msg.senderType !== 'user' ? sentReplies.get(msg.messageId) : undefined
    return clipTopicText(local || extractCardTitle(msg.bodyContent))
  }
  const mentions = msg.mentions ?? []
  let text = extractLarkMessageText(msg.msgType, msg.bodyContent ?? '', mentions)
  if (!text) {
    return null
  }
  for (const m of mentions) {
    if (m.name) {
      const esc = m.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      text = text.replace(new RegExp(`${esc}(?![A-Za-z0-9_])`, 'g'), () => `@${m.name}`)
    }
  }
  text = text.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
  return text ? clipTopicText(text) : null
}

export async function readLarkTopicHistory(deps: HistoryDeps): Promise<LarkTopicHistoryResult> {
  const timeoutMs = deps.timeoutMs ?? TOPIC_HISTORY_TIMEOUT_MS
  const deadlineAt = Date.now() + timeoutMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('lark_topic_history_timeout')), timeoutMs)
    timer.unref?.()
  })
  const work = fetchHistory(deps, deadlineAt)
  work.catch(() => undefined)
  try {
    return await Promise.race([work, deadline])
  } catch (error) {
    return { status: 'failed', error }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchHistory(deps: HistoryDeps, deadlineAt: number): Promise<LarkTopicHistoryOk> {
  const { client, routed, stateStore, watermarkCreateTime } = deps
  const { app, bot, event } = routed
  const reqOpts = {
    containerId: event.threadId!,
    containerIdType: 'thread' as const,
    maxRateLimitRetries: 0,
    ...(deps.signal ? { signal: deps.signal } : {})
  }
  const wmMs = parseMs(watermarkCreateTime)
  const currentMs = parseMs(event.createTime)

  const page = await client.listMessages({
    ...reqOpts,
    sortType: 'ByCreateTimeDesc',
    pageSize: PAGE_SIZE
  })
  let fetchedRoot: LarkListedMessage | undefined
  if (wmMs === undefined && page.hasMore) {
    const asc = await client.listMessages({ ...reqOpts, sortType: 'ByCreateTimeAsc', pageSize: 2 })
    fetchedRoot =
      (event.rootId ? asc.items.find((m) => m.messageId === event.rootId) : undefined) ??
      asc.items[0]
  }

  const chrono = page.items.toReversed()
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
    const text = formatHistoryMessage(msg)
    return text ? { msg, text } : null
  }
  const toEntries = (list: LarkListedMessage[]) => list.flatMap((m) => prepare(m) ?? [])

  let selected: { msg: LarkListedMessage; text: string }[]
  let leadMore = false
  let rootMore = false
  if (wmMs !== undefined) {
    const eligible = toEntries(beforeCur.filter((m) => (parseMs(m.createTime) ?? -Infinity) > wmMs))
    selected = eligible.slice(-TOPIC_HISTORY_MAX_MESSAGES)
    leadMore =
      eligible.length > TOPIC_HISTORY_MAX_MESSAGES ||
      (page.hasMore && (parseMs(chrono[0]?.createTime) ?? Infinity) > wmMs)
  } else {
    const eligible = toEntries(beforeCur)
    const rootMsg =
      fetchedRoot ??
      (event.rootId ? beforeCur.find((m) => m.messageId === event.rootId) : undefined) ??
      beforeCur[0]
    const rootEntry = rootMsg ? prepare(rootMsg) : null
    if (!page.hasMore && eligible.length <= TOPIC_HISTORY_MAX_MESSAGES) {
      selected = eligible
    } else if (rootEntry) {
      const rest = eligible.filter((e) => e.msg.messageId !== rootEntry.msg.messageId)
      const tail = rest.slice(-(TOPIC_HISTORY_MAX_MESSAGES - 1))
      selected = [rootEntry, ...tail]
      rootMore = page.hasMore || rest.length > tail.length
    } else {
      selected = eligible.slice(-TOPIC_HISTORY_MAX_MESSAGES)
      leadMore = page.hasMore || eligible.length > selected.length
    }
  }

  const names = new Map<string, string>()
  const addName = (id?: string, name?: string) =>
    id && name && name !== id && !names.has(id) ? void names.set(id, name) : undefined
  addName(app.ownerOpenId, app.ownerName)
  bot.members
    .filter((m) => botMemberSource(m) === 'lark' && m.workspaceId === app.appId)
    .forEach((m) => addName(m.id, m.name))
  stateStore.listSeenPeople(app.appId).forEach((p) => addName(p.openId, p.name))
  for (const m of [
    ...event.mentions,
    ...[...page.items, ...(fetchedRoot ? [fetchedRoot] : [])].flatMap((x) => x.mentions ?? [])
  ]) {
    addName(m.openId, m.name)
  }
  const needsMembers = [
    event.senderOpenId,
    ...selected.flatMap((e) =>
      e.msg.senderType === 'user' && e.msg.senderId ? [e.msg.senderId] : []
    )
  ].some((id) => !names.has(id))
  if (needsMembers) {
    ;(await loadChatMembers(client, app.appId, event.chatId)).forEach((n, id) => addName(id, n))
  }

  const expansion = await expandLarkHistoryMergeForwards({
    entries: selected,
    client,
    app,
    bot,
    stateStore,
    names,
    resolveLocalBotName: deps.resolveLocalBotName,
    maxTotalChars: TOPIC_HISTORY_MAX_MESSAGE_CHARS,
    deadlineAt,
    maxCount: MAX_HISTORY_MERGE_FORWARDS,
    threadKey: `${app.appId}:${event.threadId!}`,
    ignoreRetryState: deps.ignoreWatermark,
    signal: deps.signal
  })

  const items: ConnectorContextItem[] = leadMore ? [{ kind: 'more' }] : []
  selected.forEach(({ msg, text }, idx) => {
    const id = msg.senderId ?? ''
    if (msg.senderType !== 'user') {
      const botName = id ? (deps.resolveLocalBotName?.(id) ?? names.get(id)) : undefined
      items.push({ kind: 'bot', ...(botName && botName !== id ? { name: botName } : {}), text })
    } else {
      const role = id ? localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, id) : null
      const name = id ? (names.get(id) ?? id) : undefined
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

  return {
    status: 'ok',
    items,
    senderName: names.get(event.senderOpenId),
    ...(expansion.incomplete ? { incompleteExpansion: true } : {}),
    commitExpansionState: expansion.commitRetryState
  }
}
