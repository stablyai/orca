// Bounded Feishu/Lark group-topic history reader.
import { botMemberSource } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { localSenderRole } from '../external-conversations/local-connector-admission'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import { extractLarkMessageText } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import { clipTopicText, getLarkSentReply, loadChatMembers } from './lark-topic-turn'

export const TOPIC_HISTORY_MAX_MESSAGES = 20
export const TOPIC_HISTORY_TIMEOUT_MS = 2_000
const PAGE_SIZE = 50

export type LarkTopicHistoryResult =
  | { status: 'ok'; items: ConnectorContextItem[]; senderName?: string }
  | { status: 'failed'; error: unknown }

type HistoryDeps = {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  watermarkCreateTime?: string
  resolveLocalBotName?: (appId: string) => string | undefined
  timeoutMs?: number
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
    const local = msg.senderType !== 'user' ? getLarkSentReply(msg.messageId) : undefined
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
      text = text.replace(new RegExp(`${esc}(?![A-Za-z0-9_])`, 'g'), `@${m.name}`)
    }
  }
  text = text.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
  return text ? clipTopicText(text) : null
}

export async function readLarkTopicHistory(deps: HistoryDeps): Promise<LarkTopicHistoryResult> {
  const timeoutMs = deps.timeoutMs ?? TOPIC_HISTORY_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('lark_topic_history_timeout')), timeoutMs)
    timer.unref?.()
  })
  const work = fetchHistory(deps)
  work.catch(() => undefined)
  try {
    return await Promise.race([work, deadline])
  } catch (error) {
    return { status: 'failed', error }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchHistory(
  deps: HistoryDeps
): Promise<{ status: 'ok'; items: ConnectorContextItem[]; senderName?: string }> {
  const { client, routed, stateStore, watermarkCreateTime } = deps
  const { app, bot, event } = routed
  const reqOpts = {
    containerId: event.threadId!,
    containerIdType: 'thread' as const,
    maxRateLimitRetries: 0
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
  const toEntries = (list: LarkListedMessage[]) =>
    list.flatMap((m) => {
      const entry = prepare(m)
      return entry ? [entry] : []
    })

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
  const addName = (id?: string, name?: string) => {
    if (id && name && name !== id && !names.has(id)) {
      names.set(id, name)
    }
  }
  addName(app.ownerOpenId, app.ownerName)
  bot.members
    .filter((m) => botMemberSource(m) === 'lark' && m.workspaceId === app.appId)
    .forEach((m) => addName(m.id, m.name))
  stateStore.listSeenPeople(app.appId).forEach((p) => addName(p.openId, p.name))
  ;[
    ...event.mentions,
    ...[...page.items, ...(fetchedRoot ? [fetchedRoot] : [])].flatMap((x) => x.mentions ?? [])
  ].forEach((m) => addName(m.openId, m.name))

  const humanIds = [
    event.senderOpenId,
    ...selected.flatMap((e) =>
      e.msg.senderType === 'user' && e.msg.senderId ? [e.msg.senderId] : []
    )
  ]
  if (humanIds.some((id) => !names.has(id))) {
    const fetched = await loadChatMembers(client, app.appId, event.chatId)
    fetched.forEach((name, id) => addName(id, name))
  }

  const items: ConnectorContextItem[] = leadMore ? [{ kind: 'more' }] : []
  selected.forEach(({ msg, text }, idx) => {
    const id = msg.senderId ?? ''
    if (msg.senderType !== 'user') {
      const botName = id ? (deps.resolveLocalBotName?.(id) ?? names.get(id)) : undefined
      items.push({ kind: 'bot', ...(botName && botName !== id ? { name: botName } : {}), text })
    } else {
      const role = id ? localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, id) : null
      const name = id ? names.get(id) : undefined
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

  return { status: 'ok', items, senderName: names.get(event.senderOpenId) }
}
