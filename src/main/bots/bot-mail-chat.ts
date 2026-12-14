// Where an agent's mail meant for one of its chats lands: that chat while it takes mail, else the Home
// Chat of the person it was for, including the reports of workers a room member started once that
// member's chat closes.
import type { Bot } from '../../shared/bot-types'
import type { BotGroupMember } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatTakingMail, botChatTakingMailNow } from '../runtime/rpc/methods/bots-chats'
import { runtimeBotChats } from './bot-chat-session'
import { handOverBotChatToHome, isBotHandoverSuppressed } from './bot-side-chat-handover'
import { botHomeOfChat } from './bot-conversation-acts-for'
import { retiredBotHomeOf } from './bot-home-agent-binding'
import { indexedBotHomeRoot } from './bot-stale-home-release'
import { pausedBotChatHoldsMail } from './bot-paused-mail'
import { botHome, type BotHomeOf } from '../../shared/bots/bot-home-of'

/** A reachable chat that is a Home the bot's agent no longer runs. Mail replaces that Home instead
 *  of starting another turn on the previous provider. */
export function retiredHomeForMail(
  bot: Bot,
  chatId: string,
  liveSessionId: string
): BotHomeOf | null {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(liveSessionId) ?? null
  const rootOf = indexedBotHomeRoot(store)
  return (
    retiredBotHomeOf(bot, chatId, record, rootOf) ??
    retiredBotHomeOf(bot, liveSessionId, record, rootOf)
  )
}

/** The session mail for `chatId` reaches; its person's Home Chat once that chat takes none (a room
 *  deleted or left, a chat closed), so item changes and worker reports are never left without a reader.
 *  A Home still bound to the provider the bot left is replaced first, the same as its next open. */
export async function botMailSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string
): Promise<string> {
  const original = await botChatTakingMail(runtime, bot, chatId)
  if (original) {
    // Held mail waits on the running Home. Replacing it would close a turn pause is letting finish.
    if (bot.paused && pausedBotChatHoldsMail(runtime, original.sessionId)) {
      return original.sessionId
    }
    const retired = retiredHomeForMail(bot, chatId, original.sessionId)
    if (!retired) {
      return original.sessionId
    }
    return botHomeMailSession(runtime, bot, retired)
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
