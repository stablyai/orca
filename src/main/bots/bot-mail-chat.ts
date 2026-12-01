// Where a bot's mail meant for one of its chats lands: that chat while it takes mail, else Home Chat,
// including the reports of workers a room member started once that member's chat closes.
import type { Bot } from '../../shared/bot-types'
import type { BotGroupMember } from '../../shared/bots/bot-group'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { handOverCoordinatorChatRuns } from '../runtime/orchestration/db/runs/run-coordinator-handover'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { botChatTakingMail, botChatTakingMailNow } from '../runtime/rpc/methods/bots-chats'
import { runtimeBotChats } from './bot-chat-session'

/** The session mail for `chatId` reaches; Home Chat once that chat takes none (a room deleted or
 *  left, a chat closed), so item changes and worker reports are never left without a reader. */
export async function botMailSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string
): Promise<string> {
  const original = await botChatTakingMail(runtime, bot, chatId)
  return original ? original.sessionId : botHomeMailSession(runtime, bot)
}

/** The Home Chat session that takes the bot's mail now. */
export async function botHomeMailSession(runtime: OrcaRuntimeService, bot: Bot): Promise<string> {
  const home = await runtimeBotChats(runtime).ensure(bot.id)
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
  const recipient =
    botChatTakingMailNow(runtime, bot, chatId) ??
    (bot.chatSessionId && botChatTakingMailNow(runtime, bot, bot.chatSessionId))
  // The saved Home id can still name a retired chat while a reset creates its successor.
  return !!recipient && recipient.sessionId === sessionId
}

export async function handOverClosedBotChatRuns(
  runtime: OrcaRuntimeService,
  bot: Bot,
  sessionIds: readonly string[]
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const sources = sessionIds
    .filter(isOrcaSessionId)
    .filter(
      (orcaSessionId) =>
        db.runsBoundToCoordinator({ orcaSessionId, paneKey: null, terminalHandle: null }).length > 0
    )
  if (sources.length === 0) {
    return
  }
  const to = await botHomeMailSession(runtime, bot)
  if (isOrcaSessionId(to)) {
    for (const from of sources) {
      handOverCoordinatorChatRuns(db, from, to)
    }
  }
}

/** Closes a room member's chat and gives its outstanding Runs to Home. */
export async function closeMemberChat(
  runtime: OrcaRuntimeService,
  member: BotGroupMember
): Promise<void> {
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const closed = await closeStructuredAgentSessionChild(member.sessionId, { runtime })
  const bot = runtime.bots.list().find((entry) => entry.id === member.botId)
  if (!bot) {
    return
  }
  const handOver = (): Promise<void> =>
    handOverClosedBotChatRuns(runtime, bot, [member.sessionId]).catch((error) =>
      console.warn('[bot-chat] could not hand over Runs of a closed member chat', error)
    )
  if (closed.stopped) {
    await handOver()
  } else if (closed.whenStartEnds) {
    // A close that waits for a slow start must not hold up closing the other members.
    void closed.whenStartEnds
      .then((stopped) => (stopped ? handOver() : undefined))
      .catch(() => undefined)
  }
}
