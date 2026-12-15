// Closing and replacing a bot's Home Chat (`/new` or agent change): active Runs hand over once
// durable; finished Runs unbind cleanly.
import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botHome, botHomeKey, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import type { BotTurnEnd } from './bot-run-turn-watch'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { retireChatRuns } from '../runtime/orchestration/db/runs/retired-coordinator-runs'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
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

// Shared per-Home lock queues so replacement checks wait for an in-flight reset.
export const botHomeQueues = new Map<string, Promise<void>>()
export const botHomeLockKey = (botId: string, of: BotHomeOf) => `${botId}:${botHomeKey(of)}`

export const HOME_REPLACED_RESULT_NOTICE =
  "This run's Home Chat was replaced by a new Home Chat, so no result was sent."

/** True when `sessionId` is no longer that person's Home Chat (waits for an in-flight reset). */
export function isBotHomeReplaced(
  listBots: () => readonly Bot[],
  botId: string,
  of: BotHomeOf,
  sessionId: string
): Promise<boolean> {
  return runKeyedSerializedOperation(botHomeQueues, botHomeLockKey(botId, of), async () => {
    const bot = listBots().find((entry) => entry.id === botId)
    const current = bot ? botHome(bot, of) : null
    return current !== null && current !== sessionId
  })
}

export async function replacedHomeRunCompletion(input: {
  automation: Pick<Automation, 'bot'>
  bot: Bot
  target: Pick<AutomationBotTarget, 'runsIn' | 'resultsTo'>
  sessionId: string
  ended: Extract<BotTurnEnd, { unavailable: string }>
  homeOf: (bot: Bot, target: Automation['bot']) => BotHomeOf
  homeReplaced?: (bot: Bot, home: BotHomeOf, sessionId: string) => Promise<boolean> | boolean
}): Promise<{ status: 'completed'; outputSnapshot: null; error?: string } | null> {
  if (
    input.ended.unavailable !== 'unread' ||
    input.target.runsIn !== 'chat' ||
    !input.homeReplaced
  ) {
    return null
  }
  const home = input.homeOf(input.bot, input.automation.bot)
  const chosenChat = input.automation.bot?.chat?.sessionId
  const ranInHomeChat =
    !chosenChat || chosenChat !== input.sessionId || botHome(input.bot, home) === input.sessionId
  if (!ranInHomeChat || !(await input.homeReplaced(input.bot, home, input.sessionId))) {
    return null
  }
  const needsExternalDelivery =
    input.target.resultsTo !== 'none' && input.target.resultsTo !== 'chat'
  return {
    status: 'completed',
    outputSnapshot: null,
    ...(needsExternalDelivery ? { error: HOME_REPLACED_RESULT_NOTICE } : {})
  }
}

export const runtimeHomeReplaced =
  (runtime: Pick<OrcaRuntimeService, 'bots'>) =>
  (bot: Bot, home: BotHomeOf, sessionId: string): Promise<boolean> =>
    isBotHomeReplaced(() => runtime.bots.list(), bot.id, home, sessionId)
