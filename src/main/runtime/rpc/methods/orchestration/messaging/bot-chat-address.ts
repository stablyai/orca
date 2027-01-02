// `--to bot:<name> --chat <id>`: mail to one of a bot's chats, which then routes as that chat's
// session address does; `--chat new` starts a new chat for it.
import { botOfAddress, parseBotAddress } from '../../../../../../shared/bot-roster'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../../../shared/shell/launch/shell-argument-quoting'
import {
  terminalWorkerStartCommand,
  terminalWorkerTargetOfRef
} from '../../../../../../shared/bots/items/bot-item-terminal-ref'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { botNotHere, isBotRequestPurpose } from '../../../../../bots/requests/bot-request-policy'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { Bot } from '../../../../../../shared/bot-types'
import { callerBotId, resolveItem } from '../../bots/items/write-support'
import { botChatMailReach, botChatTakingMail } from '../../bots/chats/chat-reach'
import { mayReachBot, refuse } from './bot-recipient'
import { sendToBot, type BotSendReceipt } from './bot-request-send'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { assertNoStatusFiles, recordedStatusSender, senderBot } from './bot-status-note'
import { itemMailFilesBody, withItemMailFiles } from './bot-item-mail-files'

/** `--chat new`: the receiving bot starts a new chat for a handoff or question. */
export const BOT_NEW_CHAT = 'new'

/** `--chat new` goes with `--to bot:<name>` and a handoff or question, so no other mail (status
 *  included: it brings no job) opens a chat. */
export function assertNewChatAddress(to: string, type: string | undefined): void {
  if (parseBotAddress(to) === null || !isBotRequestPurpose(type) || type === 'status') {
    throw new OrchestrationError(
      'invalid_argument',
      '--chat new starts a new chat on a bot, yours included, so send it with --to bot:<name> and --type handoff or --type question.'
    )
  }
}

/** `--chat` and bot addresses, ahead of ordinary routing: the address mail goes on to, or the
 *  receipt when a bot took it. */
export async function routeBotMail(
  context: Parameters<typeof sendToBot>[0],
  input: Omit<Parameters<typeof sendToBot>[1], 'newChat' | 'chatPicked'> & {
    params: { chat?: string; item?: string; files?: string[] }
    /** From a paired Orca: files it uploaded to this Orca's store for the item's chat. */
    attachments?: readonly string[]
    /** Refuses the chat `--chat` or `--item` leads to, before anything is stored. */
    requireChat?: (chat: OrcaSessionAddress) => Promise<void>
  }
): Promise<{ to: string; body?: string } | { receipt: BotSendReceipt }> {
  const callerSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const statusSender = await recordedStatusSender(
    context.runtime,
    input,
    input.sender,
    callerSessionId
  )
  assertNoStatusFiles(statusSender, input.params.files)
  const { chat: rawChat, item } = await chatForItem(
    context.runtime,
    input.to,
    input.params,
    statusSender,
    async () =>
      // A paired computer's mail names an item by the number it has here.
      input.messageId === undefined
        ? ((await senderBot(context.runtime, input.sender, callerSessionId)).bot?.id ??
          callerBotId(context))
        : undefined
  )
  const chat = input.homeOnceClosed
    ? await chatUnlessClosed(context.runtime, input.to, rawChat)
    : rawChat
  const newChat = chat === BOT_NEW_CHAT
  if (input.requireChat && chat !== undefined && !newChat) {
    await input.requireChat(await botChatAddress(context.runtime, input.to, chat))
  }
  const mail = await withItemMailFiles(
    context.runtime,
    { ...input, params: { ...input.params, item } },
    chat
  )
  let to = mail.to
  if (newChat) {
    assertNewChatAddress(to, mail.params.type)
  } else if (chat) {
    to = await botChatAddress(context.runtime, to, chat)
  }
  // Checked first so other mail keeps sending without a pause before it is stored.
  const toBot =
    mayReachBot(context.runtime, to, mail.sender) &&
    (await sendToBot(context, {
      ...mail,
      to,
      newChat,
      chatPicked: mail.params.item !== undefined && mail.params.chat === undefined,
      pairedDevice: !!context.pairedDeviceId
    }))
  if (toBot) {
    return { receipt: toBot.receipt }
  }
  // Ordinary mail takes no image blocks: its admitted files all go in its body.
  return mail.images === input.images ? { to } : { to, body: itemMailFilesBody(mail) }
}

/** Drops a named chat to Home Chat only when that chat is confirmed closed, never on transient
 *  unverifiable lineage or missing records. */
async function chatUnlessClosed(
  runtime: OrcaRuntimeService,
  to: string,
  chat: string | undefined
): Promise<string | undefined> {
  if (chat === undefined || chat === BOT_NEW_CHAT) {
    return chat
  }
  const name = parseBotAddress(to)
  const bot = name === null ? undefined : botOfAddress(runtime.parts.bots.records.list(), name)
  if (!bot) {
    return chat
  }
  const sessionId = chatSessionId(chat)
  if (!sessionId) {
    return chat
  }
  return (await botChatMailReach(runtime, bot, sessionId)).kind === 'closed' ? undefined : chat
}

/** `--item <n>` names the chat that owns item n while it takes mail, else the Home Chat, as the
 *  item's own change mail goes. A question or handoff may name that same chat with `--chat` too, which
 *  is then the only place it may land. `item`: its uid, so that no later step reads the number another
 *  way. */
async function chatForItem(
  runtime: OrcaRuntimeService,
  to: string,
  { chat, item, type }: { chat?: string; item?: string; type?: string },
  /** A recorded status may name its sender's own item: it lands on that item, not in a chat. */
  statusSender: Bot | null,
  sentBy: () => Promise<string | undefined>
): Promise<{ chat?: string | undefined; item?: string }> {
  if (item === undefined) {
    return { chat }
  }
  if (chat !== undefined && type !== 'question' && type !== 'handoff') {
    throw new OrchestrationError(
      'invalid_argument',
      'Pass --item or --chat, not both: only --type question and --type handoff take the two together. Nothing was sent.'
    )
  }
  const bot = addressedBot(runtime, to, '--item', item)
  const store = runtime.parts.bots.botItems.store()
  const record = await resolveItem(store, item, statusSender?.id ?? (await sentBy()))
  if (record.ownerBotId === statusSender?.id) {
    return { item: record.uid }
  }
  if (record.ownerBotId !== bot.id) {
    throw new OrchestrationError(
      'invalid_argument',
      `Item ${record.number} is not ${bot.name}'s, so pick one that \`orca bot item list --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` lists.`
    )
  }
  if (chat === undefined) {
    const takesMail = await botChatTakingMail(runtime, bot, record.chatId)
    return { chat: takesMail ? record.chatId : undefined, item: record.uid }
  }
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  if (!namesItemChat(runtime, chat, record.chatId)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Item ${record.number} is in chat:${record.chatId}, so pass that chat, or only one of --item and --chat. Nothing was sent.`
    )
  }
  return { chat: record.chatId, item: record.uid }
}

function namesItemChat(runtime: OrcaRuntimeService, chat: string, itemChatId: string): boolean {
  const sessionId = chatSessionId(chat)
  const { chatRootOf } = runtime.parts.bots.botItems
  // A /clear gives the chat a new session id; the item keeps the chat's first one.
  return sessionId !== null && chatRootOf(sessionId) === chatRootOf(itemChatId)
}

/** `orca bot chats` prints `chat:<id>`; the bare id and a session address name a chat too. */
function chatSessionId(chat: string): OrcaSessionId | null {
  const id = chat.startsWith('chat:') ? chat.slice('chat:'.length) : chat
  return parseOrcaSessionAddress(id) ?? (isOrcaSessionId(id) ? id : null)
}

function addressedBot(runtime: OrcaRuntimeService, to: string, flag: string, item?: string): Bot {
  const name = parseBotAddress(to)
  if (name === null) {
    const terminal = flag === '--item' ? terminalWorkerTargetOfRef(to) : null
    if (terminal !== null) {
      const itemRef = item?.trim() || '<n>'
      throw new OrchestrationError(
        'invalid_argument',
        `--item names one of a bot's items, so send it with --to bot:<name>. To hand the task to that running agent, run \`${terminalWorkerStartCommand(terminal, itemRef)}\`.`
      )
    }
    throw new OrchestrationError(
      'invalid_argument',
      `${flag} names one of a bot's ${flag === '--chat' ? 'chats' : 'items'}, so send it with --to bot:<name>.`
    )
  }
  const { records } = runtime.parts.bots
  return botOfAddress(records.list(), name) ?? refuse(botNotHere(name, records))
}

/** `--to bot:<name> --chat <id>`: the address of that chat, refused unless it is one of that bot's. */
export async function botChatAddress(
  runtime: OrcaRuntimeService,
  to: string,
  chat: string
): Promise<OrcaSessionAddress> {
  const bot = addressedBot(runtime, to, '--chat')
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  const sessionId = chatSessionId(chat)
  if (!sessionId || botOfSession(runtime.parts.bots.records, sessionId)?.id !== bot.id) {
    return refuse({
      code: 'bot_chat_not_found',
      message: `${bot.name} has no chat ${chat}, so pick one that \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` lists.`
    })
  }
  return formatOrcaSessionAddress(sessionId)
}
