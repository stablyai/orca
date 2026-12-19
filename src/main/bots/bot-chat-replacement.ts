// Closing and replacing a bot's Home Chat (`/new` or agent change): active Runs hand over once
// durable; finished Runs unbind cleanly.
import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { sameBotHome, type BotHomeOf } from '../../shared/bots/bot-home-of'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { retireChatRuns } from '../runtime/orchestration/db/runs/retired-coordinator-runs'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import { rewriteGoogleSetupWaitingCard } from '../google/google-setup-chat-cards'
import { googleSetupRuns } from '../google/google-setup-runs'
import { handOverBotChatToHome } from './bot-side-chat-handover'

type Closed = Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>

export async function closeReplacedBotChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  close: (
    id: string,
    opts: { runtime: OrcaRuntimeService; skipBotHandover?: boolean }
  ) => Promise<Closed> = closeStructuredAgentSessionChild
): Promise<Closed> {
  return close(sessionId, { runtime, skipBotHandover: true })
}

export async function handOverReplacedBotChatRuns(
  runtime: OrcaRuntimeService,
  bot: Bot,
  replacedSessionId: string | null,
  nextSessionId: string,
  homeOf?: BotHomeOf
): Promise<void> {
  if (homeOf) {
    carryGoogleSetupToNewHome(bot.id, homeOf, nextSessionId)
  }
  if (!replacedSessionId || replacedSessionId === nextSessionId) {
    return
  }
  const chatTitle =
    readAgentSessionRecordStore()?.getRecord(replacedSessionId)?.conversationName ?? null
  await handOverBotChatToHome(runtime, bot, {
    sessionIds: [replacedSessionId],
    chatId: replacedSessionId,
    chatTitle,
    reason: 'replaced',
    targetSessionId: nextSessionId,
    ...(homeOf ? { homeOf } : {})
  })
  // After a handover no Run is bound here; if handover returned early, retire as before.
  retireChatRuns(runtime, replacedSessionId)
}

/** A Google setup running in this person's Home carries on in the new one: its waiting card is
 *  written there, since the cards it wrote before stay in the replaced Chat. Another person's run
 *  (a teammate's Home) and a finished one are left alone. */
export function carryGoogleSetupToNewHome(
  botId: string,
  of: BotHomeOf,
  nextSessionId: string
): void {
  try {
    const run = googleSetupRuns().get(botId)
    if (run?.state === 'running' && run.home && sameBotHome(run.home, of)) {
      rewriteGoogleSetupWaitingCard(nextSessionId, run)
    }
  } catch (error) {
    // Reading or saving the run can fail; the Home handover goes on without the card.
    console.warn('[bots] could not carry the Google setup card to the new Home', error)
  }
}

/** `/new` and an agent change alike: nothing reads the replaced Chat's unread mail again. */
export async function dropReplacedChatMail(
  runtime: OrcaRuntimeService,
  botId: string,
  replaced: string | null
): Promise<void> {
  if (replaced) {
    // Loaded here: the request outcomes reach bot groups, which open Chats through this module.
    const { dropUnreadBotRequests } =
      await import('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    await dropUnreadBotRequests(runtime, botId, 'new-chat', replaced)
  }
}

export function isBotSessionThreadLinked(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExternalConversationSeam' | 'requireStore'>>,
  sessionId: string
): boolean {
  if (runtime.getExternalConversationSeam?.()?.linkForSession(sessionId)) {
    return true
  }
  try {
    const store = runtime.requireStore?.()
    return Boolean(store && findLinkForSession(store, sessionId))
  } catch {
    return false
  }
}

/** The selector native chat resolves a bot's home folder workspace by. */
export function botWorkspaceSelector(bot: Pick<Bot, 'folderWorkspaceId'>): string {
  return `id:${folderWorkspaceKey(bot.folderWorkspaceId)}`
}

/** Stops a bot's conversation and removes its tab; its history stays. */
export const closeBotSession = (runtime: OrcaRuntimeService, sessionId: string) =>
  closeStructuredAgentSessionChild(sessionId, { runtime })

/** The bot as a chat on `agent` runs it: another agent starts on its own defaults, since the bot's
 *  launch belongs to its agent. */
export function botOnAgent(bot: Bot, agent: BotAgent | undefined): Bot {
  return agent && agent !== bot.agent ? botOnSetup(bot, { agent }) : bot
}
