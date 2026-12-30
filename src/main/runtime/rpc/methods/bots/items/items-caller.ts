// Who is calling `bots.items.*`: only a bot's own chat on this host writes, and the author is always
// that bot. Look around and Tidy-up runs resolve to their bot too, so they may read but never write.
import type { Bot } from '../../../../../../shared/bot-types'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { isBotBackgroundRun } from '../../../../../bots/automations/bot-background-run-records'
import { botOfCaller } from '../../../../../bots/access/bot-of-caller'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import type { BotItemBotActor } from '../../../../../bots/items/bot-items-input'
import type { BotItemSource } from '../../../../../bots/items/bot-items-schema'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { isBotOwnChat } from '../../../../../bots/chats/bot-own-chat'
import {
  botItemAccessOfCaller,
  botItemPeopleOfChat,
  type BotItemAccess
} from '../../../../../bots/items/bot-item-access'
import type { BotConversationActsForSources } from '../../../../../bots/access/bot-conversation-acts-for'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'

export type BotItemWriter = {
  bot: Bot
  actor: BotItemBotActor
  /** The calling session itself (a /clear moves it on; the chat id is its lineage's root). */
  sessionId: string
  source: BotItemSource
  /** Whom an item this chat adds acts for: its teammates' accounts, or null for the owner. */
  actsForAccounts: readonly string[] | null
}

type CallerRuntime = {
  parts: {
    commands: BotConversationActsForSources['parts']['commands']
    bots: Pick<RuntimeBotsPart, 'records' | 'lookAround' | 'botItems'>
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getOrchestrationDb' | 'getExistingOrchestrationDb'
    >
  }
}

/** The items a call may reach, by the caller the host verified (a chat's or worker's session, a
 *  paired Orca), else the terminal its call names; never a claimed session id. */
export function itemsAccess(
  context: Pick<RpcContext, 'runtime' | 'orchestrationCaller'> &
    Partial<Pick<RpcContext, 'callerScope' | 'orchestrationCompatibilityEvidence'>>
): BotItemAccess {
  const session = sessionCallerOf(context.orchestrationCaller)
  const terminal = context.orchestrationCompatibilityEvidence
  return botItemAccessOfCaller(context.runtime, {
    share: botShareScopeOf(context),
    peer: context.orchestrationCaller?.kind === 'peer',
    identity: session
      ? { handle: session.address, paneKey: session.paneKey, sessionId: session.sessionId }
      : terminal?.terminalHandle || terminal?.paneKey
        ? { handle: terminal.terminalHandle ?? '', paneKey: terminal.paneKey ?? null }
        : null
  })
}

/** The chat session the host verified behind a call; null for a Look around or Tidy-up run. */
export function attendedChatOf(
  context: Pick<RpcContext, 'runtime' | 'orchestrationCaller'>
): string | null {
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (!sessionId) {
    return null
  }
  const record = readAgentSessionRecordStore()?.getRecord(sessionId) ?? { sessionId }
  return isBotBackgroundRun(context.runtime.parts.bots.lookAround, record) ? null : sessionId
}

const ONLY_BOT_CHATS =
  "Only a bot writes items, from one of its own chats. Run this from the bot's chat; your owner changes items in Orca."
const BACKGROUND_READ_ONLY =
  'Look around and Tidy-up runs read items but never change them. Suggest the change instead.'

/** The session a caller claims, honored only from this host's own CLI. */
function claimedSession(
  callerSessionId: string | undefined,
  context: Pick<RpcContext, 'pairedDeviceId'>
) {
  return context.pairedDeviceId === undefined ? callerSessionId : undefined
}

/** The bot whose items a read is for: `--bot` names one, else the calling chat's or run's bot. */
export function itemsReader(
  params: { botId?: string; callerSessionId?: string },
  context: Pick<RpcContext, 'runtime' | 'pairedDeviceId'>
): Bot {
  const { runtime } = context
  if (params.botId) {
    const named = runtime.parts.bots.records.list().find((bot) => bot.id === params.botId)
    if (!named) {
      throw new InvalidArgumentError('bot_not_found')
    }
    return named
  }
  const bot = botOfCaller(runtime, params.callerSessionId, context.pairedDeviceId)
  if (!bot) {
    throw new InvalidArgumentError('Name the bot with --bot, or run this from the bot’s chat.')
  }
  return bot
}

/** The writing bot and chat; refused for anything but a bot's own chat on this host. */
export function itemsWriter(
  callerSessionId: string | undefined,
  context: Pick<RpcContext, 'runtime' | 'pairedDeviceId'>
): BotItemWriter {
  const runtime: CallerRuntime = context.runtime
  const sessionId = claimedSession(callerSessionId, context)
  if (!sessionId || !runtime.parts.bots.records.enabled()) {
    throw new BotItemError('invalid_argument', ONLY_BOT_CHATS)
  }
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId) ?? null
  const background =
    runtime.parts.bots.lookAround.botOfLook(sessionId) !== null ||
    runtime.parts.bots.lookAround.botOfReplyOnly(sessionId) !== null ||
    (record !== null && isBotBackgroundRun(runtime.parts.bots.lookAround, record))
  if (background) {
    throw new BotItemError('invalid_argument', BACKGROUND_READ_ONLY)
  }
  const bot = botOfSession(runtime.parts.bots.records, sessionId)
  if (!bot || !store || !record || !isOrcaSessionId(sessionId)) {
    throw new BotItemError('invalid_argument', ONLY_BOT_CHATS)
  }
  const rootOf = createCanonicalOrcaSessionResolver(store)
  const root = (id: string) => (isOrcaSessionId(id) ? rootOf(id) : id)
  if (!isBotOwnChat(record, runtime.parts.orchestration.getOrchestrationDb(), store)) {
    throw new BotItemError('invalid_argument', ONLY_BOT_CHATS)
  }
  const chatId = root(sessionId)
  return {
    bot,
    actor: { kind: 'bot', botId: bot.id, chatId },
    sessionId,
    actsForAccounts: botItemPeopleOfChat(runtime, chatId),
    // Read only by writes that make an item or ask on one: it lists the bot's thread chats and runs.
    get source() {
      return runtime.parts.bots.botItems.chatSource(
        bot,
        chatId,
        root,
        record?.conversationName ?? null
      )
    }
  }
}

/** A bot's own chat; null for a worker, a background run and anyone's own agent. */
export function ownBotChat(
  runtime: RpcContext['runtime'],
  sessionId: string
): BotItemWriter | null {
  try {
    return itemsWriter(sessionId, { runtime, pairedDeviceId: undefined })
  } catch (error) {
    if (error instanceof BotItemError) {
      return null
    }
    throw error
  }
}
