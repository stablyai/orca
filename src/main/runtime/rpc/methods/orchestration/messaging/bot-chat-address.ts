// `--to bot:<name> --chat <id>`: mail to one of a bot's chats, which then routes as that chat's
// session address does; `--chat new` starts a new chat for it.
import { botOfAddress, parseBotAddress } from '../../../../../../shared/bot-roster'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../../../shared/shell/launch/shell-argument-quoting'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import {
  terminalWorkerStartCommand,
  terminalWorkerTargetOfRef
} from '../../../../../../shared/bots/bot-item-terminal-ref'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { botNotFound, isBotRequestPurpose } from '../../../../../bots/bot-request-policy'
import { runtimeBotGroups } from '../../../../../bots/bot-group-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { Bot } from '../../../../../../shared/bot-types'
import { resolveItem } from '../../bots-items-write-support'
import { botChatMailReach, botChatTakingMail } from '../../bots-chats'
import { mayReachBot, refuse } from './bot-recipient'
import { sendToBot } from './bot-request-send'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { assertNoStatusFiles, recordedStatusSender } from './bot-status-note'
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
  }
): Promise<{ to: string; body?: string } | { receipt: unknown }> {
  const callerSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const statusSender = await recordedStatusSender(
    context.runtime,
    input,
    input.sender,
    callerSessionId
  )
  assertNoStatusFiles(statusSender, input.params.files)
  const rawChat = await chatForItem(context.runtime, input.to, input.params, statusSender)
  const chat = input.homeOnceClosed
    ? await chatUnlessClosed(context.runtime, input.to, rawChat)
    : rawChat
  if (chat === BOT_NEW_CHAT && (input.params.files?.length || input.attachments?.length)) {
    throw new OrchestrationError(
      'invalid_argument',
      '--file cannot ride a --chat new send: the chat does not exist yet, so pass --item <n> or --chat <id>. Nothing was sent.'
    )
  }
  const admitted = await withItemMailFiles(
    context.runtime,
    input,
    chat,
    await groupRoomClaimSession(context.runtime, callerSessionId, input.to)
  )
  let admissionCommitted = false
  try {
    const mail = admitted.mail
    const newChat = chat === BOT_NEW_CHAT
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
        chatPicked: mail.params.item !== undefined,
        pairedDevice: !!context.pairedDeviceId,
        onAdmissionCommitted: () => {
          admissionCommitted = true
        }
      }))
    if (toBot) {
      if (toBot.sent === false) {
        await admitted.discard()
      }
      return { receipt: toBot.receipt }
    }
    // Ordinary mail takes no image blocks: its admitted files all go in its body.
    return mail.images === input.images ? { to } : { to, body: itemMailFilesBody(mail) }
  } catch (error) {
    if (!admissionCommitted) {
      await admitted.discard()
    }
    throw error
  }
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
  const bot = name === null ? undefined : botOfAddress(runtime.bots.list(), name)
  if (!bot) {
    return chat
  }
  const sessionId = botChatRecordId(chat)
  if (!sessionId) {
    return chat
  }
  return (await botChatMailReach(runtime, bot, sessionId)).kind === 'closed' ? undefined : chat
}

/** `--item <n>` names the chat that owns item n while it takes mail, else the Home Chat, as the
 *  item's own change mail goes. */
async function chatForItem(
  runtime: OrcaRuntimeService,
  to: string,
  { chat, item }: { chat?: string; item?: string },
  /** A recorded status may name its sender's own item: it lands on that item, not in a chat. */
  statusSender: Bot | null = null
): Promise<string | undefined> {
  if (item === undefined) {
    return chat
  }
  if (chat !== undefined) {
    throw new OrchestrationError(
      'invalid_argument',
      'Pass --item or --chat, not both. Nothing was sent.'
    )
  }
  const bot = addressedBot(runtime, to, '--item', item)
  const record = await resolveItem(runtime.botItems.store(), item)
  if (record.ownerBotId === statusSender?.id) {
    return undefined
  }
  if (record.ownerBotId !== bot.id) {
    throw new OrchestrationError(
      'invalid_argument',
      `Item ${record.number} is not ${bot.name}'s, so pick one that \`orca bot item list --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` lists.`
    )
  }
  return (await botChatTakingMail(runtime, bot, record.chatId)) ? record.chatId : undefined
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
  const bots = runtime.bots.list()
  return botOfAddress(bots, name) ?? refuse(botNotFound(name, bots))
}

/** A group member's mail lands in the target's chat in its room, so files sent with it claim there,
 *  never in the bot's Home outside the room; null when this send is not one of those. The same
 *  member-of-group lookup `groupPeerScope` delivers by. */
async function groupRoomClaimSession(
  runtime: OrcaRuntimeService,
  senderSessionId: string | undefined,
  to: string
): Promise<string | null> {
  if (!senderSessionId || !isBotGroupMemberSession(senderSessionId)) {
    return null
  }
  const name = parseBotAddress(to)
  const bot = name === null ? undefined : botOfAddress(runtime.bots.list(), name)
  if (!bot) {
    return null
  }
  const found = runtimeBotGroups(runtime).store.memberOf(senderSessionId)
  return found?.group.members.find((member) => member.botId === bot.id)?.sessionId ?? null
}

/** `orca bot chats` prints `chat:<id>`; the bare id and a session address name one chat. */
export function botChatRecordId(chat: string): OrcaSessionId | null {
  const id = chat.startsWith('chat:') ? chat.slice('chat:'.length) : chat
  return parseOrcaSessionAddress(id) ?? (isOrcaSessionId(id) ? id : null)
}

/** Mail-file claims use the chat's stable /clear root; reach lookup then finds its live successor. */
export function botChatTakingMailRecordId(
  chat: string,
  store?: Parameters<typeof canonicalOrcaSessionId>[1]
): OrcaSessionId | null {
  const id = botChatRecordId(chat)
  return id === null ? null : canonicalOrcaSessionId(id, store)
}

/** `--to bot:<name> --chat <id>`: the address of that chat, refused unless it is one of that bot's. */
export async function botChatAddress(
  runtime: OrcaRuntimeService,
  to: string,
  chat: string
): Promise<OrcaSessionAddress> {
  const bot = addressedBot(runtime, to, '--chat')
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const sessionId = botChatRecordId(chat)
  if (!sessionId || botOfSession(runtime.bots, sessionId)?.id !== bot.id) {
    return refuse({
      code: 'bot_chat_not_found',
      message: `${bot.name} has no chat ${chat}, so pick one that \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` lists.`
    })
  }
  return formatOrcaSessionAddress(sessionId)
}
