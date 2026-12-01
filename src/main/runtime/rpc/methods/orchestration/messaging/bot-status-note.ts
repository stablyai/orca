// A bot's `send --type status` to another bot or its own other chat wakes no one: where its work
// stands lives on an item, so Orca records it there and the other bot reads it when it needs it.
import {
  BOT_ITEM_OPEN_STATUSES,
  isOpenBotItemStatus
} from '../../../../../../shared/bots/bot-items'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import type { OrchestrationPartyIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { botRequestRefusal, botNotFound } from '../../../../../bots/bot-request-policy'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItemRecord } from '../../../../../bots/bot-items-schema'
import type { BotItemsRemote } from '../../../../../bots/bot-items-ops'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import { assertNoWaitingAsk, itemUidOfRequest } from './bot-status-waiting-ask'
import { resolveItem } from '../../bots-items-write-support'
import type { PairedSender } from '../../../../../../shared/orchestration/mailbox/paired-sender-name'
import {
  creatorSession,
  refuse,
  toOtherChat,
  type ActingSender,
  type ReceivingBot
} from './bot-recipient'

export type BotStatusNoteReceipt = {
  recorded: { item: number; bot: string }
  /** Empty, so an older CLI that knows only sent mail prints this receipt's `next` too. */
  messages: []
  recipients: 0
  next: string
}

type StatusMail = { subject: string; body?: string; item?: string; images?: readonly string[] }

const CANDIDATES_SHOWN = 6

const STATUS_FILES_REFUSAL =
  'A status is recorded on an item, which takes no files this way. Nothing was sent. Attach them with `orca bot item comment <n> --text "..." --file <path>`.'

const NO_OPEN_ITEM_STATUS_REFUSAL =
  'No open item to record this status on, so nothing was sent. If the other bot needs to act, use --type question or --type handoff; if it is waiting on your answer, reply to its message with `orca orchestration reply --id <msg>`; to record status on your own item, pass --item <n> or run `orca bot item comment <n> --text "..."`; otherwise there is nothing to send, so tell your owner that, and don\'t make an item to hold it or offer to send it as a message.'

/** Whether a bot's own status send (not an item comment, paired mail or a group room's) is recorded
 *  instead of sent. */
function isRecordedStatus(
  mail: { params: { type?: string }; messageId?: string; to: string },
  sessionId: string | null | undefined
): boolean {
  return (
    mail.params.type === 'status' &&
    mail.messageId === undefined &&
    !mail.to.includes('bot-group-member-') &&
    !isBotGroupMemberSession(sessionId)
  )
}

/** The bot whose own status send this is, when Orca records it instead of sending it; null for any
 *  other mail. Read before `--item` routing and `--file` claims, which a recorded status skips. */
export async function recordedStatusSender(
  runtime: OrcaRuntimeService,
  mail: { params: { type?: string }; messageId?: string; to: string },
  sender: OrchestrationPartyIdentity,
  callerSessionId: string | undefined
): Promise<Bot | null> {
  if (mail.params.type !== 'status' || mail.messageId !== undefined) {
    return null
  }
  // Which chat is a bot's is read from the session host, so it is up before the sender is placed.
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const sessionId =
    creatorSession(runtime.getOrchestrationDb(), sender).sessionId ?? callerSessionId
  const bot = sessionId ? botOfSession(runtime.bots, sessionId) : null
  return bot && isRecordedStatus(mail, sessionId) ? bot : null
}

/** Whether a paired remote bot's status send is recorded or refused instead of delivered as mail. */
export function isPairedBotStatusMail(mail: {
  params: { type?: string }
  to: string
  pairedSender?: PairedSender
}): boolean {
  return (
    Boolean(mail.pairedSender?.botName) &&
    mail.params.type === 'status' &&
    !mail.to.includes('bot-group-member-')
  )
}

/** A recorded status takes no files: refused before any is claimed. */
export function assertNoStatusFiles(
  statusSender: Bot | boolean | null,
  files: readonly string[] | undefined
) {
  if (statusSender && files?.length) {
    throw new OrchestrationError('invalid_argument', STATUS_FILES_REFUSAL)
  }
}

/** A bot's own status send is recorded instead of sent, after the checks any bot request passes;
 *  null for any other mail. */
export async function statusNoteInstead(
  context: RpcContext,
  mail: {
    params: StatusMail & { type?: string }
    messageId?: string
    to: string
    images?: readonly string[]
    pairedSender?: PairedSender
  },
  acting: ActingSender,
  receiving: ReceivingBot
): Promise<{ receipt: unknown; nudge: () => void } | null> {
  const { runtime } = context
  const { bot, sessionId } = acting
  const pairedBotName = mail.pairedSender?.botName ?? null
  const isPairedBotStatus =
    !bot &&
    pairedBotName !== null &&
    mail.params.type === 'status' &&
    !mail.to.includes('bot-group-member-')
  if (!isPairedBotStatus && (!bot || !sessionId || !isRecordedStatus(mail, sessionId))) {
    return null
  }
  const target = runtime.bots.list().find((entry) => entry.id === receiving.bot.id)
  const refusal = target
    ? botRequestRefusal({
        enabled: runtime.bots.enabled(),
        target,
        senderBotId: bot?.id ?? null,
        toOtherChat: toOtherChat(receiving, sessionId),
        type: 'status',
        fromWorker: acting.worker !== undefined
      })
    : botNotFound(receiving.bot.name, runtime.bots.list())
  if (refusal || !target) {
    return refuse(refusal ?? botNotFound(receiving.bot.name, runtime.bots.list()))
  }
  if (isPairedBotStatus) {
    if (mail.images?.length) {
      throw new OrchestrationError('invalid_argument', STATUS_FILES_REFUSAL)
    }
    if (mail.params.item === undefined) {
      throw new OrchestrationError('invalid_argument', NO_OPEN_ITEM_STATUS_REFUSAL)
    }
    const store = runtime.botItems.store()
    const trimmed = mail.params.item.trim()
    const item = /^\d+$/.test(trimmed) ? await store.byNumber(Number(trimmed)) : undefined
    if (!item) {
      throw new OrchestrationError(
        'not_found',
        `No item ${trimmed} on this computer, so nothing was recorded. \`orca bot item list\` lists yours.`
      )
    }
    if (!isOpenBotItemStatus(item.status)) {
      throw new OrchestrationError(
        'item_closed',
        `Item ${item.number} is closed, so nothing was recorded.`
      )
    }
    const text = `Status from ${pairedBotName} for ${target.name}: ${mail.params.subject}${mail.params.body?.trim() ? `\n\n${mail.params.body}` : ''}`
    await store.orcaComment(item.uid, text, 'bot-status')
    const owner =
      runtime.bots.list().find((entry) => entry.id === item.ownerBotId)?.name ?? 'its bot'
    const n = item.number
    const receipt: BotStatusNoteReceipt = {
      recorded: { item: n, bot: owner },
      messages: [],
      recipients: 0,
      next: `Recorded on item ${n}; NOT delivered, ${target.name} won't see it until it reads that item (\`orca bot item show ${n}\`). If ${target.name} must act on this (an approval, a stop, an instruction), send it as a handoff instead.`
    }
    context.recordMutationReceipt?.(receipt)
    return { receipt, nudge: () => {} }
  }
  if (!bot || !sessionId) {
    return null
  }
  const sameBot = target.id === bot.id
  // A worker reports to its creator, which can reply to the bot request.
  const askerSessionId = sameBot && !acting.worker ? (receiving.chat ?? target.chatSessionId) : null
  if (!sameBot || askerSessionId) {
    const store = runtime.botItems.store()
    const named = mail.params.item
      ? await resolveItem(store, mail.params.item).catch(() => null)
      : null
    const asker = { id: target.id, name: target.name, sessionId: askerSessionId }
    await assertNoWaitingAsk(runtime.getOrchestrationDb(), store, asker, bot.id, sessionId, named)
  }
  const receipt = await recordBotStatusNote(runtime, { ...acting, bot, sessionId }, target, {
    ...mail.params,
    images: mail.images
  })
  context.recordMutationReceipt?.(receipt)
  return { receipt, nudge: () => {} }
}

async function recordBotStatusNote(
  runtime: OrcaRuntimeService,
  acting: ActingSender & { bot: Bot; sessionId: string },
  target: Bot,
  mail: StatusMail
): Promise<BotStatusNoteReceipt> {
  if (mail.images?.length) {
    throw new OrchestrationError('invalid_argument', STATUS_FILES_REFUSAL)
  }
  const store = runtime.botItems.store()
  const item = await statusItem(runtime, store, acting, mail.item)
  const text = `Status from ${acting.bot.name} for ${target.name}: ${mail.subject}${mail.body?.trim() ? `\n\n${mail.body}` : ''}`
  await store.orcaComment(item.uid, text, 'bot-status')
  const owner = runtime.bots.list().find((bot) => bot.id === item.ownerBotId)?.name ?? 'its bot'
  const n = item.number
  // The bot's own other chat is the reader there, not the bot by name.
  const reader = target.id === acting.bot.id ? 'your other chat' : target.name
  return {
    recorded: { item: item.number, bot: owner },
    messages: [],
    recipients: 0,
    next: `Recorded on item ${n}; NOT delivered, ${reader} won't see it until it reads that item (\`orca bot item show ${n}\`). If ${reader} must act on this (an approval, a stop, an instruction), send it as a handoff instead.`
  }
}

/** The item the status is about: the one `--item` names, the worker's, the item request that woke
 *  the turn, or the sending chat's one open item. Never a guess between several. */
async function statusItem(
  runtime: OrcaRuntimeService,
  store: BotItemsRemote,
  acting: ActingSender & { bot: Bot; sessionId: string },
  named: string | undefined
): Promise<BotItemRecord> {
  const chatOpen = (limit = CANDIDATES_SHOWN) =>
    store.list({
      botId: acting.bot.id,
      chatIds: [runtime.botItems.chatRootOf(acting.sessionId)],
      statuses: BOT_ITEM_OPEN_STATUSES,
      limit
    })
  if (named !== undefined) {
    const trimmed = named.trim()
    const item = /^\d+$/.test(trimmed) ? await store.byNumber(Number(trimmed)) : undefined
    if (!item) {
      throw new OrchestrationError(
        'not_found',
        `No item ${trimmed} on this computer, so nothing was recorded. \`orca bot item list\` lists yours.`
      )
    }
    if (!isOpenBotItemStatus(item.status)) {
      const open = await chatOpen()
      const others = open.items.length > 0 ? ` Open items in this chat: ${listed(open)}.` : ''
      throw new OrchestrationError(
        'item_closed',
        `Item ${item.number} is closed, so nothing was recorded.${others}`
      )
    }
    return item
  }
  if (acting.worker) {
    const linked = await store.list({
      botId: acting.bot.id,
      link: { kind: 'dispatch', ref: acting.worker },
      statuses: BOT_ITEM_OPEN_STATUSES,
      limit: CANDIDATES_SHOWN
    })
    if (linked.items.length > 0) {
      return pickOne(linked)
    }
  }
  const woken = itemUidOfRequest(acting.turn.actingOnRequestId)
  const wokenItem = woken ? await store.get(woken) : null
  if (wokenItem?.ownerBotId === acting.bot.id && isOpenBotItemStatus(wokenItem.status)) {
    return wokenItem
  }
  return pickOne(await chatOpen())
}

type OpenItems = Awaited<ReturnType<BotItemsRemote['list']>>

/** The open items a read found, and how many there are when the read was cut off. */
function listed({ items, counts }: OpenItems): string {
  const total = BOT_ITEM_OPEN_STATUSES.reduce((sum, status) => sum + (counts[status] ?? 0), 0)
  const names = items.map((item) => `${item.number} (${item.title})`).join(', ')
  return total > items.length ? `${names} (showing ${items.length} of ${total})` : names
}

function pickOne(open: OpenItems): BotItemRecord {
  const { items } = open
  if (items.length === 1) {
    return items[0]!
  }
  if (items.length === 0) {
    throw new OrchestrationError('invalid_argument', NO_OPEN_ITEM_STATUS_REFUSAL)
  }
  throw new OrchestrationError(
    'invalid_argument',
    `A status is recorded on the item it is about, and this chat has several open items: ${listed(open)}. Nothing was sent. To answer a bot waiting on you, reply to its message (\`orca orchestration reply --id <msg>\`). Otherwise send it again once, with --item <n> for the one item it is about; if it is about none of them, there is nothing to record, so don't make an item to hold it or offer to send it as a message.`
  )
}
