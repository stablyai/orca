// Where an agent's mail meant for one of its chats lands: that chat while it takes mail, else the Home
// Chat of the person it was for, including the reports of workers a room member started once that
// member's chat closes.
import type { Bot } from '../../../shared/bot-types'
import type { BotGroupMember } from '../../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  botChatMailReach,
  botChatTakingMail,
  botChatTakingMailNow
} from '../../runtime/rpc/methods/bots-chats'
import { runtimeBotChats } from '../bot-chat-session'
import { handOverBotChatToHome, isBotHandoverSuppressed } from '../runs/bot-side-chat-handover'
import { botHomeOfChat } from '../access/bot-conversation-acts-for'
import type { BotItemRecord } from '../items/bot-items-schema'
import { botHome } from '../../../shared/bots/bot-home-of'
import type { BotItemChatOpenTargetResult } from '../../../shared/rpc-contract/bots-items-params'

/** The session mail for `chatId` reaches; its person's Home Chat once that chat takes none (a room
 *  deleted or left, a chat closed), so item changes and worker reports are never left without a reader. */
export async function botMailSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string
): Promise<string> {
  const original = await botChatTakingMail(runtime, bot, chatId)
  if (original) {
    return original.sessionId
  }
  return botHomeMailSession(runtime, bot, botHomeOfChat(runtime, bot, chatId))
}

/** The Home Chat session that takes the bot's mail now. */
export async function botHomeMailSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  homeOf: ReturnType<typeof botHomeOfChat> = 'owner'
): Promise<string> {
  const home = await runtimeBotChats(runtime).ensure(bot.id, homeOf)
  return botChatTakingMailNow(runtime, bot, home)?.sessionId ?? home
}

/** The destination still takes this mail after a claim; check and insert in the same turn. */
export function botMailSessionStillCurrent(
  runtime: OrcaRuntimeService,
  botId: string,
  chatId: string,
  sessionId: string
): boolean {
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    return false
  }
  const home = botHome(bot, botHomeOfChat(runtime, bot, chatId))
  const recipient =
    botChatTakingMailNow(runtime, bot, chatId) ?? (home && botChatTakingMailNow(runtime, bot, home))
  // The saved Home id can still name a retired chat while a reset creates its successor.
  return !!recipient && recipient.sessionId === sessionId
}

/** The session an item's Chat link opens: the current Home Chat once the Home Chat it came from is
 *  confirmed closed, else the item's own chat. */
async function itemChatLinkSession(
  runtime: Parameters<typeof botChatMailReach>[0],
  bot: Bot,
  { chatId, source }: Pick<BotItemRecord, 'chatId' | 'source'>
): Promise<string> {
  const home = botHome(bot, 'owner')
  if (source.kind !== 'home' || !home) {
    return chatId
  }
  const reach = await botChatMailReach(runtime, bot, chatId)
  return reach.kind === 'closed' ? home : chatId
}

/** Where the answer to an item's open question goes, read without making a Home Chat: the sibling chat
 *  that asked while it is open, else the item's own, else its person's Home Chat. Undefined while the
 *  host can't tell. */
async function itemAnswerSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  item: BotItemRecord
): Promise<string | undefined> {
  const [view] = await runtime.botItems.views([item], true, false, undefined, false)
  const home = botHome(bot, botHomeOfChat(runtime, bot, item.chatId))
  const chats = [
    view?.question?.askedIn?.id,
    view?.chat.gone ? null : item.chatId,
    home && runtime.botItems.chatRootOf(home)
  ]
  for (const chatId of chats) {
    const reach = chatId ? await botChatMailReach(runtime, bot, chatId) : null
    if (reach && reach.kind !== 'closed') {
      return reach.kind === 'reachable' ? reach.sessionId : undefined
    }
  }
  return undefined
}

/** Which sessions an item opens: its Chat link's, and the one its answer goes to when that is known. */
export async function botItemChatOpenTarget(
  runtime: OrcaRuntimeService,
  bot: Bot,
  item: BotItemRecord
): Promise<BotItemChatOpenTargetResult> {
  const answerSessionId = await itemAnswerSession(runtime, bot, item)
  return {
    sessionId: await itemChatLinkSession(runtime, bot, item),
    ...(answerSessionId ? { answerSessionId } : {})
  }
}

/** Closes a room member's chat. The workers it started still report, so its Runs go to the chat
 *  that reads the bot's mail for it now (Home Chat), as its items' mail does. */
export async function closeMemberChat(
  runtime: OrcaRuntimeService,
  member: BotGroupMember
): Promise<void> {
  // A closed host would skip the close, leaving the chat taking mail and its Runs where they are.
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const suppressed = isBotHandoverSuppressed(member.botId)
  const chatTitle =
    readAgentSessionRecordStore()?.getRecord(member.sessionId)?.conversationName ?? null
  const closed = await closeStructuredAgentSessionChild(member.sessionId, {
    evictedBy: 'bot-group-member-close',
    runtime,
    skipBotHandover: true
  })
  if (suppressed || isBotHandoverSuppressed(member.botId)) {
    return
  }
  const finish = async () => {
    const bot = runtime.bots.list().find((entry) => entry.id === member.botId)
    if (!bot) {
      return
    }
    await handOverBotChatToHome(runtime, bot, {
      sessionIds: [member.sessionId],
      chatId: member.sessionId,
      chatTitle,
      reason: 'closed'
    })
  }
  if (closed.stopped) {
    await finish()
  } else if (closed.whenStartEnds) {
    void closed.whenStartEnds.then((settled) => (settled ? finish() : undefined))
  }
}
