// Attachments of the message a Lark reply quotes: one same-chat parent lookup on its own budget, then author checks.
import type { Bot } from '../../shared/bot-types'
import { localSenderRole } from '../external-conversations/local-connector-admission'
import type { InboundAttachmentItem } from '../external-conversations/connector-inbound-attachments'
import type { LarkAppCredential } from './lark-credential-store'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkInboundMessageEvent } from './lark-ws-events'

// Its own budget: the message's own downloads get their full time after it.
const QUOTE_LOOKUP_MS = 20_000
export const QUOTED_AUTHOR_DENIED =
  'Skipped the quoted attachment. Only the owner or invited people can supply files.'
const LOOKUP_FAILED =
  'Could not check the quoted message. Check group message access or send the file in a DM.'

export type LarkQuote = { items: InboundAttachmentItem[]; author?: string; notice?: string }

export function canAskLarkBot(
  app: Pick<LarkAppCredential, 'botId' | 'ownerOpenId'> | undefined,
  bots: readonly Bot[],
  appId: string,
  botId: string,
  openId: string
): boolean {
  // A rebind hands the app to another bot while this turn still targets the first one.
  const bot = app?.botId === botId && bots.find((b) => b.id === botId)
  return Boolean(bot && localSenderRole(bot, 'lark', appId, app.ownerOpenId, openId))
}

async function withinBudget<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(QUOTE_LOOKUP_MS)
  const aborted = Promise.withResolvers<never>()
  const onAbort = () => aborted.reject(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    // Rate-limit backoff sleeps ignore the signal, so race it as well.
    return await Promise.race([work(signal), aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export async function lookupLarkQuote(input: {
  client: LarkRestClient
  event: LarkInboundMessageEvent
  canAsk: (openId: string) => boolean
  list: (msgType: string, content: string) => InboundAttachmentItem[]
}): Promise<LarkQuote> {
  const { event, canAsk, list } = input
  const parentId = event.parentId
  const isDM = event.chatType === 'p2p'
  // A DM thread can name its root as the parent of every follow-up.
  const skipThreadRoot = isDM && (!event.rootId || event.rootId === parentId)
  if (!parentId || (skipThreadRoot && event.threadId)) {
    return { items: [] }
  }
  const failed = (dmNotice?: string): LarkQuote => ({
    items: [],
    notice: isDM ? dmNotice : LOOKUP_FAILED
  })
  const response = await withinBudget((signal) =>
    input.client.authedGet(
      `/open-apis/im/v1/messages/${encodeURIComponent(parentId)}?user_id_type=open_id`,
      signal
    )
  ).catch(() => null)
  const items = asLarkRecord(response?.data)?.items
  const item = Array.isArray(items) ? asLarkRecord(items[0]) : null
  if (!item) {
    return failed()
  }
  if (item.message_id !== parentId || item.chat_id !== event.chatId) {
    return failed('Could not verify the quoted message.')
  }
  if (skipThreadRoot && asLarkString(item.thread_id)) {
    return { items: [] }
  }
  const quoted = list(
    asLarkString(item.msg_type) ?? '',
    asLarkString(asLarkRecord(item.body)?.content) ?? ''
  )
  if (!quoted.length) {
    return { items: [] }
  }
  if (item.deleted !== false) {
    return failed(
      'The quoted attachment is unavailable. If you sent it, please send it again here.'
    )
  }
  const sender = asLarkRecord(item.sender)
  const author =
    sender?.sender_type === 'user' && sender.id_type === 'open_id'
      ? asLarkString(sender.id)
      : undefined
  if (!author || !canAsk(author) || (isDM && author !== event.senderOpenId)) {
    return {
      items: [],
      notice: !isDM
        ? QUOTED_AUTHOR_DENIED
        : sender?.sender_type === 'app'
          ? 'I cannot open quoted files sent by a bot. Please send the file again here.'
          : 'Only attachments you sent in this chat can be quoted.'
    }
  }
  return { items: quoted.map((entry) => ({ ...entry, quoted: true })), author }
}
