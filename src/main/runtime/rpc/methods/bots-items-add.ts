// `bots.items.add`: an item in the caller's chat, or (`--for`, `--chat`) for another bot or another of
// its own chats. The second goes as ordinary bot request mail from the calling chat; the item is made
// in the chat the request landed in, right after it is stored and before that chat is woken. A crash
// between the two leaves mail naming an item never made.
import { randomUUID } from 'node:crypto'
import type { BotItemsAddParams } from '../../../../shared/rpc-contract/bots-items-params'
import { BotItemError } from '../../../bots/bot-item-error'
import { BOT_ITEM_LIMITS } from '../../../../shared/bots/bot-items'
import { botItemRequestMail } from '../../../bots/bot-items-mail-text'
import {
  assertBotItemAddable,
  uniqueBotItemLinks,
  type BotItemInitialBinding,
  type BotItemLinkInput
} from '../../../bots/bot-items-input'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { buildGroupSessionMap } from '../../../../shared/bots/bot-item-context-bindings'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { BotRequestAsker } from '../../../../shared/bots/bot-acts-for'
import type { RpcContext } from '../core'
import type { BotItemWriter } from './bots-items-caller'
import { readBotTurnStart } from './orchestration/messaging/bot-turn-origin'
import { keptAskers } from './bots-items-close-acts-for'
import { botChatAddress } from './orchestration/messaging/bot-chat-address'
import { sendToBot } from './orchestration/messaging/bot-request-send'
import {
  botNamed,
  parseItemLink,
  parseWritableItemLink,
  writeResult,
  writerOf,
  type BotItemWriteResult
} from './bots-items-write-support'
import { botItemPeopleOfChat } from '../../../bots/bot-item-access'

export async function addItem(
  params: BotItemsAddParams,
  context: RpcContext
): Promise<BotItemWriteResult> {
  const { runtime } = context
  const writer = writerOf(params, context)
  const store = runtime.botItems.store()
  const typed = (params.links ?? []).map((ref) => parseWritableItemLink(ref, '<n>'))
  const { startedIn, actsFor } = await turnStart(context, writer)
  const links = uniqueBotItemLinks(startedIn ? withOrigin(typed, startedIn) : typed)
  const target = params.forBot
    ? botNamed(params.forBot, writer.bot, runtime.bots.list())
    : writer.bot
  const fields = {
    title: params.title,
    ...(params.description !== undefined ? { description: params.description } : {}),
    ...(params.doneMeans !== undefined ? { doneMeans: params.doneMeans } : {}),
    status: params.status ?? 'planned',
    links,
    ...(startedIn ? { startedIn } : {}),
    ...(actsFor ? { actsFor } : {})
  }
  if (target.id === writer.bot.id && params.chat === undefined) {
    const outcome = await store.add(
      {
        ...fields,
        ownerBotId: writer.bot.id,
        chatId: writer.actor.chatId,
        source: writer.source,
        actsForAccounts: writer.actsForAccounts,
        initialBinding: resolveInitialBinding(runtime, writer.actor.chatId)
      },
      writer.actor
    )
    return writeResult(context, outcome, writer)
  }
  assertBotItemAddable(fields)
  const uid = randomUUID()
  const to = params.chat
    ? await botChatAddress(runtime, `bot:${target.name}`, params.chat)
    : `bot:${target.name}`
  const sent = await sendItemRequest(context, {
    type: 'handoff',
    to,
    messageId: `msg_item_${uid.replaceAll('-', '')}`,
    ...botItemRequestMail({ uid, ...fields, doneMeans: params.doneMeans ?? null })
  })
  try {
    const chatId = runtime.botItems.chatRootOf(sent.landed)
    const title = runtime.botItems.chatTitleOf(chatId)
    const actsForAccounts = botItemPeopleOfChat(runtime, chatId)
    const outcome = await store.add(
      {
        ...fields,
        uid,
        ownerBotId: target.id,
        chatId,
        source: runtime.botItems.chatSource(
          target,
          chatId,
          (id) => runtime.botItems.chatRootOf(id),
          title
        ),
        madeBy: { botId: writer.bot.id, chatId: writer.actor.chatId },
        actsForAccounts,
        initialBinding: resolveInitialBinding(runtime, chatId)
      },
      writer.actor
    )
    return await writeResult(context, outcome, writer)
  } finally {
    sent.nudge()
  }
}

/** Resolves optional four-level context metadata (groupId/tabId/tabKind) for a new item. */
function resolveInitialBinding(
  runtime: RpcContext['runtime'],
  sessionId: string
): BotItemInitialBinding {
  let groupId: string | null = null
  if (isBotGroupMemberSession(sessionId)) {
    try {
      const groups = runtime.getOrchestrationDb()?.listBotGroups() ?? []
      groupId = buildGroupSessionMap(groups)[sessionId] ?? null
    } catch {
      groupId = null
    }
  }
  let tabId: string | null = null
  try {
    tabId = runtime.currentLocalStructuredSessionPresentation?.(sessionId)?.tabId ?? null
  } catch {
    tabId = null
  }
  return {
    groupId,
    sessionId,
    tabId,
    tabKind: groupId ? 'group_room' : 'chat'
  }
}

/** The thread, issue or pull request the calling turn's work started in, so its result goes back
 *  there, and whom the turn acts for when that is firm, so a close keeps whom the item was added
 *  for; neither when the turn can't be read, which never stops the add. */
async function turnStart(
  context: RpcContext,
  writer: Pick<BotItemWriter, 'sessionId' | 'actor'>
): Promise<{ startedIn: string | null; actsFor: BotRequestAsker[] | null }> {
  try {
    const { place, actsFor } = await readBotTurnStart(
      context.runtime,
      context.runtime.getOrchestrationDb(),
      writer.sessionId,
      writer.actor.chatId
    )
    return { startedIn: place?.url ?? null, actsFor: actsFor && keptAskers(actsFor) }
  } catch (error) {
    // A newest turn only the whole conversation's sends could place: neither, as designed.
    if (!(error instanceof Error && error.name === 'JournalWindowNotIndexed')) {
      console.warn('[bots] could not read where an item started', error)
    }
    return { startedIn: null, actsFor: null }
  }
}

/** The typed links plus the origin's, unless one names the same page (a Slack link may add
 *  `?thread_ts=`). */
function withOrigin(typed: BotItemLinkInput[], url: string): BotItemLinkInput[] {
  const origin = parseItemLink(url)
  const key = (link: BotItemLinkInput) =>
    `${link.kind}:${link.kind === 'url' ? link.ref.split(/[?#]/)[0] : link.ref}`
  // An add already at the link limit keeps its own links: the origin is guidance, never a refusal.
  const full = typed.length >= BOT_ITEM_LIMITS.links
  return full || typed.some((link) => key(link) === key(origin)) ? typed : [...typed, origin]
}

/** Sends as the verified calling chat, through the path `orchestration send --to bot:` takes, so the
 *  mail carries whom the turn acts for and its chain; resolves the session the request landed in. Its
 *  recipient wakes on `nudge`. */
export async function sendItemRequest(
  context: RpcContext,
  mail: {
    type: 'handoff' | 'status'
    to: string
    messageId: string
    subject: string
    body: string
    chatPicked?: boolean
  }
): Promise<{ landed: string; nudge: () => void }> {
  const { runtime } = context
  const db = runtime.getOrchestrationDb()
  const caller = sessionCallerOf(context.orchestrationCaller)
  if (!caller) {
    throw new BotItemError('invalid_argument', "Run this from the bot's chat.")
  }
  const sent = await sendToBot(
    { runtime, orchestrationCaller: caller, recordMutationReceipt: undefined },
    {
      params: { subject: mail.subject, body: mail.body, type: mail.type },
      from: caller.address,
      to: mail.to,
      sender: caller,
      routing: { run: undefined },
      messageId: mail.messageId,
      holdNudge: true,
      chatPicked: mail.chatPicked
    }
  )
  const message = sent ? db.getMessageById(mail.messageId) : undefined
  if (!sent) {
    throw new BotItemError('invalid_argument', `${mail.to} reaches no bot on this computer.`)
  }
  if (!message) {
    // A blocked admission answers with another send's receipt and stores nothing of this one.
    throw new BotItemError(
      'invalid_argument',
      'That bot already has this request, so nothing was written.'
    )
  }
  const prefix = 'orca_session_id:'
  return {
    landed: message.to_handle.startsWith(prefix)
      ? message.to_handle.slice(prefix.length)
      : message.to_handle,
    nudge: sent.nudge
  }
}
