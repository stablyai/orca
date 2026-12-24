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
import { claimTakenOverItemUploads, openItemUploads } from './bot-item-attachment-claims'
import { botHomeOfChat } from './bot-conversation-acts-for'
import { botHome } from '../../shared/bots/bot-home-of'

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

/** The Home Chat session that takes over the `openItems` items of a chat that ended, once it claims
 *  their files; null when Home could not open, and then the saved Home claims them. */
export async function botHomeTakingItems(
  runtime: OrcaRuntimeService,
  bot: Bot,
  homeOf: ReturnType<typeof botHomeOfChat>,
  chatId: string,
  /** Every session id `chatId`'s items may be under. */
  chatIds: readonly string[],
  openItems: number
): Promise<string | null> {
  const warn = (error: unknown) => {
    console.warn('[bots] could not claim handed-over item files', error)
    return null
  }
  const items = openItems > 0 ? await runtime.botItems.existingStore().catch(warn) : null
  const uploadIds = items
    ? ((await openItemUploads(items, bot.id, chatIds, openItems).catch(warn)) ?? [])
    : []
  for (let attempt = 0; ; attempt++) {
    const home = await botHomeMailSession(runtime, bot, homeOf).catch(() => null)
    const claimant = home ?? botHome(bot, homeOf)
    if (!claimant || uploadIds.length === 0) {
      return home
    }
    await claimTakenOverItemUploads(claimant, uploadIds).catch(warn)
    if (attempt === 1 || botMailSessionStillCurrent(runtime, bot.id, chatId, claimant)) {
      return home
    }
  }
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
