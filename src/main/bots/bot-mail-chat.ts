// Where an agent's mail meant for one of its chats lands: that chat while it takes mail, else the Home
// Chat of the person it was for, including the reports of workers a room member started once that
// member's chat closes.
import type { Bot } from '../../shared/bot-types'
import type { BotGroupMember } from '../../shared/bots/bot-group'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { handOverCoordinatorChatRuns } from '../runtime/orchestration/db/runs/run-coordinator-handover'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { botChatTakingMail, botChatTakingMailNow } from '../runtime/rpc/methods/bots-chats'
import { runtimeBotChats } from './bot-chat-session'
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

/** Stops a room member's session so no new turn output can land after retirement begins. */
export async function stopMemberChat(
  runtime: OrcaRuntimeService,
  member: BotGroupMember
): Promise<StructuredAgentSessionCloseOutcome> {
  // A closed host would skip the close, leaving the chat taking mail and its Runs where they are.
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  return closeStructuredAgentSessionChild(member.sessionId, { runtime })
}

/** Hands over workers bound to a retired member's chat to the bot's current mail session. */
export async function handOverMemberChatRuns(
  runtime: OrcaRuntimeService,
  member: BotGroupMember
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const bot = runtime.bots.list().find((entry) => entry.id === member.botId)
  const from = member.sessionId
  if (
    !bot ||
    !isOrcaSessionId(from) ||
    db.runsBoundToCoordinator({ orcaSessionId: from, paneKey: null, terminalHandle: null })
      .length === 0
  ) {
    return
  }
  const to = await botMailSession(runtime, bot, from)
  if (isOrcaSessionId(to)) {
    handOverCoordinatorChatRuns(db, from, to)
  }
}

/** Closes a room member's chat. The workers it started still report, so its Runs go to the chat
 *  that reads the bot's mail for it now (Home Chat), as its items' mail does. */
export async function closeMemberChat(
  runtime: OrcaRuntimeService,
  member: BotGroupMember
): Promise<void> {
  await stopMemberChat(runtime, member)
  await handOverMemberChatRuns(runtime, member)
}
