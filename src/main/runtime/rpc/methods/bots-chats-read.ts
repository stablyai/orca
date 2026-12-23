// `bots.chats.read`: a bot reads its own group room from its other chats, with no turn, mail or
// unread change; the room stays the authority, so only a current member reads it.
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { botGroupReadLines } from '../../../../shared/bots/bot-group-read-lines'
import { BotChatRead } from '../../../../shared/rpc-contract/bots-params'
import { completedGroupReplies } from '../../../bots/bot-group-completed-replies'
import { runtimeBotGroups } from '../../../bots/bot-group-runtime'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

const DEFAULT_LINES = 20

export const BOT_CHATS_READ_METHOD = defineMethod({
  name: 'bots.chats.read',
  ...notShared('workspace'),
  params: BotChatRead,
  handler: async (params, { runtime, pairedDeviceId }) => {
    runtime.bots.assertEnabled()
    // A session id names a chat only on its own host, so a paired client's claim names none.
    const caller = pairedDeviceId === undefined ? params.callerSessionId : undefined
    const bot = caller ? botOfSession(runtime.bots, caller) : null
    if (!bot) {
      throw new InvalidArgumentError('Run this from one of the bot’s own chats.')
    }
    const raw = params.chatId.trim()
    const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
    const groups = runtimeBotGroups(runtime)
    const seat = isBotGroupMemberSession(chatId) ? groups.store.memberOf(chatId) : null
    if (seat?.member.botId !== bot.id) {
      throw new InvalidArgumentError(
        `${chatId} is not ${bot.name}'s chat in a group room it is in, so nothing was read. \`orca bot chats\` lists yours.`
      )
    }
    const limit = params.limit ?? DEFAULT_LINES
    const messages = groups.store.roomMessages(seat.group.id, seat.threadId, limit)
    const replies = await completedGroupReplies(groups, messages)
    return {
      bot: bot.name,
      room: seat.group.name,
      lines: botGroupReadLines(messages, replies, limit)
    }
  }
})
