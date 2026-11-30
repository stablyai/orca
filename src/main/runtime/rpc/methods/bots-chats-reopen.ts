// `bots.chats.reopen`: an agent brings one of a bot's closed chats back on purpose, with its history,
// so it takes mail again. Nothing reopens a chat on its own.
import { isBotAgent } from '../../../../shared/bot-types'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { BotChatReopen } from '../../../../shared/rpc-contract/bot-chats-params'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  deliverReopenedChatMail,
  redriveReopenedRunChatItems
} from '../../orchestration/mailbox/notifications/reopened-chat-mail'
import { showBotSessionTab } from '../../../bots/bot-session-tab-show'
import { defineMethod, InvalidArgumentError } from '../core'
import { namedOrCallerBot } from './bots-caller-bot'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { createCanonicalOrcaSessionResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readBotChat } from './bots-chats'

/** Brings a closed chat back as a tab in the bot's home, so it takes mail again; its history is kept. */
export const BOT_CHATS_REOPEN_METHOD = defineMethod({
  name: 'bots.chats.reopen',
  permission: 'workspace',
  params: BotChatReopen,
  handler: async (params, context) => {
    const { runtime } = context
    // The records live in the chat host, which opens lazily: after a restart, open it first.
    await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
    const named = params.chatId.startsWith(BOT_CHAT_ID_PREFIX)
      ? params.chatId.slice(BOT_CHAT_ID_PREFIX.length)
      : params.chatId
    // A chat is listed by its first id; one named after a /clear is the same chat.
    const records = readAgentSessionRecordStore()
    const id =
      records && isOrcaSessionId(named) ? createCanonicalOrcaSessionResolver(records)(named) : named
    // The chat's own bot, so another bot's chat reopens without --bot.
    const bot =
      (!params.botId && botOfSession(runtime.bots, id)) || namedOrCallerBot(params, context).bot
    const row = await readBotChat(runtime, bot, id)
    if (!row) {
      throw new InvalidArgumentError(
        `${bot.name} has no chat ${params.chatId}. orca bot chats --all lists its chats.`
      )
    }
    if (!row.closed) {
      redriveReopenedRunChatItems(runtime, row.id)
      return { reopened: false, chatId: row.id }
    }
    // A chat closed here comes back; one running on another computer, or not checkable, doesn't.
    if (row.reason !== 'ended') {
      throw new InvalidArgumentError(
        `That chat can't be reopened from here: ${row.reason === 'other-host' ? 'it runs on another computer' : 'Orca can’t check it right now'}.`
      )
    }
    const live = (records && lineageLiveSession(records, row.id)) || null
    // The chat keeps the agent it ran on, even after the bot moved to another.
    const provider = live?.provider
    const agent = provider && isBotAgent(provider) ? provider : bot.agent
    await showBotSessionTab(runtime, { ...bot, agent }, live?.sessionId ?? row.id)
    const after = await readBotChat(runtime, bot, row.id)
    if (!after || after.closed) {
      throw new InvalidArgumentError('That chat could not be reopened, so it still takes no mail.')
    }
    // A run's chat is released again once its next conversation is over.
    runtime.botRunChatCloser?.reopened(bot, row.id)
    // Mail that waited while it was closed goes in now, as it would have to an open chat.
    deliverReopenedChatMail(runtime, live?.sessionId ?? row.id)
    redriveReopenedRunChatItems(runtime, row.id)
    return { reopened: true, chatId: row.id }
  }
})
