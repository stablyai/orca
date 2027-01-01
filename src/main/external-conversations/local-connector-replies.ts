import { localItemCards } from '../bots/items/bot-item-local-cards'
import { createHash } from 'node:crypto'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import {
  isSystemNote,
  JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
  type JournalConnectorFilledReply,
  type JournalConnectorReplyRow
} from '#shared/agent-session/journal/journal-connector-reply'
import {
  isLocalChatAppSource,
  type ConnectorSource,
  type LocalChatAppSource
} from '#shared/connectors/external-conversation-link'
import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import { pluginAccountOfConversation } from '#shared/connectors/plugin-chat-accounts'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import type { ConversationEvent } from './external-conversation-events'
import { connectorFailureSentence } from '#shared/connectors/connector-failure-copy'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { unwrapLocalLinks } from '#shared/markdown/unwrap-local-links'
import { connectorPostAttempts } from './connector-post-attempts'
import { botLarkApps, botTelegramBots, type Bot } from '#shared/bot-types'
import type { SentPost } from './external-conversation-types'
import { parseTelegramRef } from '../telegram/telegram-action-refs'
import {
  parseTelegramConversationExternalId,
  telegramConversationExternalId
} from '../telegram/telegram-addressing'
import { telegramReplyAccount } from '../telegram/telegram-bridge-delivery'
import { parseLarkRef } from '../lark/lark-action-refs'
import {
  larkConversationExternalId,
  larkReplyAccount,
  parseLarkConversationExternalId
} from '../lark/lark-message-text'
import {
  parseWeComConversationExternalId,
  wecomReplyAccount
} from '#shared/connectors/wecom-addressing'
import { enqueueLocalFilledReply } from '../local-connectors/disconnect-replies'

type Filled = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export const LOCAL_REPORT_DELIVERY_PREFIX = 'report:'
export const LOCAL_POST_DELIVERY_PREFIX = 'post:'
/** A post that says the bot left its thread; kept within the post prefix, which older builds know. */
const LOCAL_LEAVE_LINE_DELIVERY_PREFIX = `${LOCAL_POST_DELIVERY_PREFIX}left-`

/** True for outbox rows not tied to an inbound platform message (reports, mid-turn replies, post-first). */
export function isLocalDirectDeliveryId(deliveryId: string): boolean {
  return (
    deliveryId.startsWith(LOCAL_REPORT_DELIVERY_PREFIX) ||
    deliveryId.startsWith(LOCAL_POST_DELIVERY_PREFIX)
  )
}

/** Deterministic id for a proactive post (37 chars; fits Feishu's 50-char uuid limit even with `:card`). */
export function localPostDeliveryId(postId: string, account: string, externalId: string): string {
  const hash = createHash('sha256')
    .update([account, externalId, postId].join('\0'))
    .digest('hex')
    .slice(0, 32)
  return `${LOCAL_POST_DELIVERY_PREFIX}${hash}`
}

/** `localPostDeliveryId` for a leave line, so a drain can tell it from a bot's own post (42 chars). */
export function localLeaveLineDeliveryId(
  postId: string,
  account: string,
  externalId: string
): string {
  return localPostDeliveryId(postId, account, externalId).replace(
    LOCAL_POST_DELIVERY_PREFIX,
    LOCAL_LEAVE_LINE_DELIVERY_PREFIX
  )
}

export const isLocalLeaveLineDeliveryId = (deliveryId: string): boolean =>
  deliveryId.startsWith(LOCAL_LEAVE_LINE_DELIVERY_PREFIX)

/** Writes one pre-filled proactive post row to the shared durable reply outbox; idempotent per postId. */
export async function enqueueLocalPostRow(
  journal: ConnectorReplyJournal | null | undefined,
  input: {
    account: string
    postId: string
    conversation: ConversationKey
    sessionId: string
    text: string
    leaveLine?: true
  }
): Promise<boolean> {
  const deliveryIdOf = input.leaveLine ? localLeaveLineDeliveryId : localPostDeliveryId
  return enqueueLocalFilledReply(journal, {
    account: input.account,
    deliveryId: deliveryIdOf(input.postId, input.account, input.conversation.externalId),
    conversation: input.conversation,
    sessionId: input.sessionId,
    prose: capAnswer(input.text, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES),
    filledAt: Date.now()
  })
}

// Whoever waits on a post, by its delivery id.
const awaited = new Map<string, (refusal: string | null) => void>()
// Without an answer by then, the outbox goes on trying alone.
const OUTCOME_WAIT_MS = 15_000

/** Why its app refused a post for good, or null once it is posted or still waits for its app. */
export const localPostRefusal = (deliveryId: string): Promise<string | null> =>
  new Promise((resolve) => {
    const settle = (refusal: string | null) => {
      clearTimeout(timer)
      awaited.delete(deliveryId)
      resolve(refusal)
    }
    const timer = setTimeout(settle, OUTCOME_WAIT_MS, null)
    awaited.set(deliveryId, settle)
  })

export const localPostsSettled = (deliveryIds: readonly string[], refusal: string | null): void =>
  deliveryIds.forEach((id) => awaited.get(id)?.(refusal))

// Led by a time, so report rows (not inbound answers) drain in delivery id order oldest first.
function reportDeliveryId(at: number, ...parts: unknown[]): string {
  const hash = createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 24)
  return `${LOCAL_REPORT_DELIVERY_PREFIX}${at.toString(36).padStart(9, '0')}${hash}`
}

export function localTurnReplyDeliveryId(
  externalId: string,
  turnId: number | null,
  at: number,
  prose: string
): string {
  return reportDeliveryId(at, externalId, turnId ?? '', at, prose)
}

type ConversationKey = { source: string; externalId: string }

// Each local connector's outbox account for a conversation, loaded with this module so a reply never
// waits on its connector's lazy start.
const LOCAL_REPLY_ACCOUNTS: Record<LocalChatAppSource, (externalId: string) => string | null> = {
  telegram: (id) => {
    const target = parseTelegramConversationExternalId(id)
    return target ? telegramReplyAccount(target.telegramBotId) : null
  },
  lark: (id) => {
    const parsed = parseLarkConversationExternalId(id)
    return parsed ? larkReplyAccount(parsed.appId) : null
  },
  wecom: (id) => {
    const parsed = parseWeComConversationExternalId(id)
    return parsed ? wecomReplyAccount(parsed.botWid) : null
  },
  // A binding's conversation id is its outbox account.
  imessage: (id) => (id.startsWith('imessage:') ? id : null),
  // Switched off, nobody would ever send what is written for them.
  plugin: (id) => (PLUGIN_CHAT_APPS_ENABLED ? `plugin:${pluginAccountOfConversation(id)}` : null)
}

/** Led by the turn's start: the same row across restarts, and before the turn's final report. */
export const localReplyDeliveryId = (
  reply: Pick<LocalReply, 'paneKey' | 'replyId' | 'turnId'>
): string => reportDeliveryId(reply.turnId, reply.paneKey, reply.replyId)

// Replies being written, by pane and reply id.
const queueing = new Map<string, Promise<void>>()

export function localReplyAccount(key: ConversationKey): string | null {
  return isLocalChatAppSource(key.source) ? LOCAL_REPLY_ACCOUNTS[key.source](key.externalId) : null
}

/** Where the outbox posts a new message in a saved group, while the bot still has that connection. */
export function localGroupConversation(bot: Bot, ref: string) {
  const telegram = parseTelegramRef(ref)
  if (telegram?.kind === 'chat') {
    const { telegramBotId, chatId } = telegram
    return botTelegramBots(bot).some((link) => link.telegramBotId === telegramBotId)
      ? {
          source: 'telegram',
          externalId: telegramConversationExternalId({ telegramBotId, chatId, kind: 'dm' })
        }
      : null
  }
  const lark = parseLarkRef(ref)
  return lark?.kind === 'chat' && botLarkApps(bot).some(({ appId }) => appId === lark.appId)
    ? { source: 'lark', externalId: larkConversationExternalId(lark.appId, lark.chatId) }
    : null
}

/** `orca bot reply` in a local connector's chat: a report row its own drainer posts, once per reply id. */
export async function queueLocalReply(
  journal: ConnectorReplyJournal | null | undefined,
  { paneKey, replyId, key, text, turnId }: LocalReply
): Promise<void> {
  const account = localReplyAccount(key)
  if (!journal?.enqueueFilled || !account) {
    throw new Error('connector_not_connected')
  }
  const queued = `${paneKey}\0${replyId}`
  // A duplicate while the first is queueing shares its outcome, refusal included.
  const running = queueing.get(queued)
  if (running) {
    return running
  }
  // Rows go once sent: this run's note keeps a retry after the post from posting it again.
  if (connectorPostAttempts.tried(paneKey, replyId)) {
    return
  }
  const run = enqueueLocalFilledReply(journal, {
    account,
    deliveryId: localReplyDeliveryId({ paneKey, replyId, turnId }),
    conversation: key,
    sessionId: chatPaneKeySessionId(paneKey) ?? paneKey,
    prose: capAnswer(text, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES),
    filledAt: Date.now(),
    turnStartedAt: turnId
  })
    .then((saved) => {
      if (!saved) {
        throw new Error('reply_not_saved')
      }
      connectorPostAttempts.attempted(paneKey, replyId, key.externalId)
    })
    .finally(() => queueing.delete(queued))
  queueing.set(queued, run)
  return run
}
type LocalReply = {
  paneKey: string
  replyId: string
  key: ConversationKey
  text: string
  turnId: number
}

function rawOwnedTurnReplyProse(
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
): string | undefined {
  if (event.stateOnly || event.origin !== 'delivery') {
    return undefined
  }
  return event.lastAssistantMessage?.trim() || undefined
}

/** Extracts the prose from a non-outbox conversation-owned turn-ended event, if any. */
export function localOwnedTurnReplyProse(
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
): string | undefined {
  const prose = rawOwnedTurnReplyProse(event)
  return prose ? redactPostText(unwrapLocalLinks(prose)) : undefined
}

/** Builds the filled outbox row for a desktop owned turn-ended event, or null if not applicable. */
export function localTurnReplyEntry(
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
): JournalConnectorFilledReply | null {
  const account = localReplyAccount(event.conversation)
  const prose = rawOwnedTurnReplyProse(event)
  if (!account || !prose) {
    return null
  }
  return {
    account,
    deliveryId: localTurnReplyDeliveryId(
      event.conversation.externalId,
      event.turnId,
      event.at,
      prose
    ),
    conversation: event.conversation,
    sessionId: chatPaneKeySessionId(event.paneKey) ?? event.paneKey,
    prose: capAnswer(prose, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES),
    filledAt: event.at,
    ...(event.turnId !== null ? { turnStartedAt: event.turnId } : {})
  }
}

/** Why a row's turn failed, as Slack words it, when the chat could tell; else null. */
export function localFailureText(
  { outcome, failure }: Filled['fill'],
  botName: string | undefined,
  at = Date.now()
): string | null {
  return failure && (outcome === 'failed' || outcome === 'interrupted')
    ? connectorFailureSentence(failure, { botName, platform: process.platform }, at)
    : null
}

export function localReplyText(
  fill: Filled['fill'],
  botName?: string,
  hostName = 'Orca'
): string | null {
  const { outcome, prose, toolsRan } = fill
  if (outcome === 'quiet' || outcome === 'unattributed' || outcome === 'stop_covered') {
    return null
  }
  const trimmed = prose?.trim()
  if ((outcome === 'answered' || isSystemNote(fill)) && trimmed) {
    return redactPostText(unwrapLocalLinks(trimmed))
  }
  const sentence = localFailureText(fill, botName) ?? outcomeSentence(outcome, hostName, toolsRan)
  return redactPostText(sentence)
}

export async function drainLocalReplies(
  journal: ConnectorReplyJournal,
  account: string,
  source: string,
  page: JournalConnectorReplyRow[],
  deliver: (first: Filled, ids: string[]) => Promise<boolean>,
  onFailure?: (error: unknown, first: Filled) => void,
  afterSent?: (first: Filled, ids: string[]) => void
): Promise<void> {
  const groups = new Map<string, Filled[]>()
  for (const row of page) {
    if (row.account !== account || row.conversation.source !== source || !row.fill) {
      continue
    }
    const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
    groups.set(key, [...(groups.get(key) ?? []), { ...row, fill: row.fill }])
  }
  for (const group of groups.values()) {
    const ids = group.map((row) => row.deliveryId)
    try {
      if (await deliver(group[0], ids)) {
        await journal.sent(ids.map((deliveryId) => ({ account, deliveryId })))
        afterSent?.(group[0], ids)
        localItemCards()?.replySent(account, group[0].conversation.externalId)
        localPostsSettled(ids, null)
      }
    } catch (error) {
      if (!onFailure) {
        throw error
      }
      onFailure(error, group[0])
    }
  }
}

/** A proactive post the app took, as `text` says it; every other row is its own chat's answer. */
export function sentOutboxPost(
  row: JournalConnectorReplyRow,
  botId: string,
  text: string
): SentPost | null {
  const { deliveryId: id, sessionId: from } = row
  return id.startsWith(LOCAL_POST_DELIVERY_PREFIX) && !isLocalLeaveLineDeliveryId(id)
    ? { id, botId, text, at: Date.now(), from }
    : null
}

type LeaveLineLink = { source: ConnectorSource; externalId: string; sessionId: string }
type LeaveLineJournal = ConnectorReplyJournal & {
  unsentAnswer?: (sessionId: string, link: ConversationKey, turnId: number) => Promise<boolean>
}

/** Builds the journal-backed `localReply` and `answerPending` callbacks for `leaveLines`. */
export function localLeaveLineJournalDeps(
  ensureHost: (() => Promise<unknown>) | undefined,
  getJournal: () => LeaveLineJournal | null,
  wake: () => void,
  replyIdOf: (link: Pick<LeaveLineLink, 'source' | 'externalId'>, turnId: number) => string
) {
  const ready = async () => (await Promise.resolve(ensureHost?.()), getJournal())
  return {
    localReply: async (link: LeaveLineLink, turnId: number, text: string) => {
      const account = localReplyAccount(link)
      if (!account) {
        return false
      }
      const saved = await enqueueLocalPostRow(await ready(), {
        account,
        postId: replyIdOf(link, turnId),
        conversation: { source: link.source, externalId: link.externalId },
        sessionId: link.sessionId,
        text,
        leaveLine: true
      })
      if (saved) {
        wake()
      }
      return saved
    },
    answerPending: async (link: LeaveLineLink, turnId: number) =>
      (await (await ready())?.unsentAnswer?.(link.sessionId, link, turnId)) === true
  }
}
