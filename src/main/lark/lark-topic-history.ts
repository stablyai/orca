// Bounded Feishu/Lark group-topic history reader.
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { botMemberSource } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { canIncludeLocalGroupAttachments } from '../local-connectors/sender-role'
import { formatLarkTopicAttachmentLines } from './lark-attachments'
import table from './lark-card-word-table.json'
import { clearLarkChatMembers, larkChatMembersWithin } from './lark-chat-members'
import { isLarkStreamMessage } from './lark-group-stream'
import { formatLarkListedMessage } from './lark-message-text'
import { addLarkCardNames, withOriginalLarkCards } from './lark-original-cards'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'

export const TOPIC_HISTORY_MAX_MESSAGES = 20
export const TOPIC_HISTORY_TIMEOUT_MS = 2_000
export const TOPIC_HISTORY_MAX_MESSAGE_CHARS = 2_000
// Kept back from the time limit, so a slow extra read never costs the messages already here.
const EXTRA_READS_MARGIN_MS = 200
const PAGE_SIZE = 50
const MAX_SENT_REPLIES = 500

const { background, done, failed, stopped, working } = table.en_us
const STATUS_CARD = new RegExp(
  `^(?:${working}|${background}|(?:${done}|${failed}|${stopped})(?: · .*)?)(?:\\s*Stop)?$`
)

const sentReplies = new Map<string, string>()

export const clipTopicText = (
  text: string,
  maxChars = TOPIC_HISTORY_MAX_MESSAGE_CHARS,
  suffix = '…'
): string => {
  const s = text.trim()
  if (s.length <= maxChars) {
    return s
  }
  let end = Math.max(0, maxChars - suffix.length)
  const code = end > 0 ? s.charCodeAt(end - 1) : 0
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1
  }
  return `${s.slice(0, end).trimEnd()}${suffix}`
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

export function lookupLarkSentReply(messageId: string): string | undefined {
  return sentReplies.get(messageId)
}

export function clearLarkTopicHistoryCache(appId?: string): void {
  if (!appId) {
    sentReplies.clear()
  }
  clearLarkChatMembers(appId)
}

export type LarkTopicHistoryResult =
  | {
      status: 'ok'
      items: ConnectorContextItem[]
      baseTexts?: string[]
      senderName?: string
      rootUnavailable: boolean
    }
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

function formatHistoryMessage(
  msg: LarkListedMessage,
  routed: LarkRoutedMessage,
  mentionNames?: ReadonlyMap<string, string>
): { text: string; baseText: string } | null {
  const localCardText = msg.senderType !== 'user' ? sentReplies.get(msg.messageId) : undefined
  const rawText = formatLarkListedMessage(msg, { localCardText, mentionNames })
  const baseText = rawText ? clipTopicText(rawText) : ''
  const fileLines = formatLarkTopicAttachmentLines(msg, routed)
  const text = [baseText, fileLines].filter(Boolean).join('\n\n')
  return text ? { text, baseText } : null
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
): Promise<Extract<LarkTopicHistoryResult, { status: 'ok' }>> {
  const { client, routed, stateStore, watermarkCreateTime } = deps
  const { app, bot, event } = routed
  const extraReadsEnd =
    Date.now() + (deps.timeoutMs ?? TOPIC_HISTORY_TIMEOUT_MS) - EXTRA_READS_MARGIN_MS
  const inStream = isLarkStreamMessage(routed)
  const remainingExtraReadMs = () => Math.max(0, extraReadsEnd - Date.now())
  const reqOpts = {
    containerId: event.threadId ?? event.chatId,
    containerIdType: inStream ? ('chat' as const) : ('thread' as const),
    maxRateLimitRetries: 0
  }
  const wmMs = parseMs(watermarkCreateTime)
  const currentMs = parseMs(event.createTime)

  const newest = { ...reqOpts, sortType: 'ByCreateTimeDesc' as const, pageSize: PAGE_SIZE }
  const oldest = { ...reqOpts, sortType: 'ByCreateTimeAsc' as const, pageSize: 2 }
  const page = await client.listMessages(newest)
  let fetchedRoot: LarkListedMessage | undefined
  const rootWaitMs = remainingExtraReadMs()
  if (!inStream && wmMs === undefined && page.hasMore && rootWaitMs > 0) {
    const asc = await withTimeout(
      client.listMessages({ ...oldest, timeoutMs: rootWaitMs }),
      rootWaitMs,
      undefined
    )
    fetchedRoot = asc?.items.find((m) => m.messageId === event.rootId) ?? asc?.items[0]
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
  const isOwnSender = (id?: string) =>
    Boolean(id && (id === app.appId || (app.botOpenId && id === app.botOpenId)))
  const prepare = (msg: LarkListedMessage) => {
    const { messageId } = msg
    // The chat of a new chain knows nothing the assistant said before; its quote is handed over apart.
    // So does that of a new thread, except of the answer it was opened on.
    const known = inStream
      ? messageId === event.parentId
      : isOwnSender(msg.senderId) && (messageId !== event.rootId || wmMs !== undefined)
    if (msg.deleted || messageId === event.messageId || known) {
      return null
    }
    const formatted = formatHistoryMessage(msg, routed)
    return formatted ? { msg, ...formatted } : null
  }
  const toEntries = (list: LarkListedMessage[]) =>
    list.flatMap((m) => {
      const entry = prepare(m)
      return entry ? [entry] : []
    })

  let selected: { msg: LarkListedMessage; text: string; baseText: string }[]
  let leadMore = false
  let rootMore = false
  let rootUnavailable = false
  if (wmMs !== undefined) {
    const eligible = toEntries(beforeCur.filter((m) => (parseMs(m.createTime) ?? -Infinity) > wmMs))
    selected = eligible.slice(-TOPIC_HISTORY_MAX_MESSAGES)
    leadMore =
      eligible.length > TOPIC_HISTORY_MAX_MESSAGES ||
      (page.hasMore && (parseMs(chrono[0]?.createTime) ?? Infinity) > wmMs)
  } else {
    const eligible = toEntries(beforeCur)
    const rootMsg = inStream
      ? undefined
      : (fetchedRoot ??
        (event.rootId ? beforeCur.find((m) => m.messageId === event.rootId) : undefined) ??
        (page.hasMore ? undefined : beforeCur[0]))
    rootUnavailable = !inStream && page.hasMore && !rootMsg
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
  addName(app.botOpenId, app.botName)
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
  const members = humanIds.some((id) => !names.has(id))
    ? larkChatMembersWithin(client, event.chatId, remainingExtraReadMs())
    : undefined
  // A saved answer already has all its words.
  const cards = await withOriginalLarkCards(
    selected.map((e) => e.msg).filter((msg) => !sentReplies.has(msg.messageId)),
    async (request) => {
      const pages = await Promise.all(
        (fetchedRoot ? [newest, oldest] : [newest]).map((query) =>
          client.listMessages({ ...query, ...request })
        )
      )
      return pages.flatMap((p) => p.items)
    },
    remainingExtraReadMs()
  )
  ;(await members)?.forEach((name, id) => addName(id, name))
  await addLarkCardNames(names, cards, client, event.chatId, remainingExtraReadMs())
  const cardById = new Map(cards.map((msg) => [msg.messageId, msg]))

  // A group always holds more.
  const cut = leadMore && !inStream
  const items: ConnectorContextItem[] = cut ? [{ kind: 'more' }] : []
  const baseTexts: string[] = cut ? [''] : []
  selected.forEach((entry, idx) => {
    const { msg } = entry
    const { text, baseText } =
      formatHistoryMessage(cardById.get(msg.messageId) ?? msg, routed, names) ?? entry
    const id = msg.senderId ?? ''
    if (isOwnSender(id) && STATUS_CARD.test(baseText)) {
      return
    }
    if (msg.senderType !== 'user') {
      const botName = id ? (deps.resolveLocalBotName?.(id) ?? names.get(id)) : undefined
      items.push({ kind: 'bot', ...(botName && botName !== id ? { name: botName } : {}), text })
    } else {
      const mayAsk = Boolean(
        id &&
        canIncludeLocalGroupAttachments(bot, 'lark', app.appId, app.ownerOpenId, event.chatId, id)
      )
      const name = id ? (names.get(id) ?? id) : undefined
      items.push({
        kind: mayAsk ? 'earlier' : 'no_access',
        userId: id || 'unknown',
        ...(name ? { name } : {}),
        text
      })
    }
    baseTexts.push(baseText)
    if (rootMore && idx === 0) {
      items.push({ kind: 'more' })
      baseTexts.push('')
    }
  })

  return {
    status: 'ok',
    items,
    baseTexts,
    senderName: names.get(event.senderOpenId),
    rootUnavailable
  }
}
