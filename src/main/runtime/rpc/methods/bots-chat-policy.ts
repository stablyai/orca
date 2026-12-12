// `bots.chatPolicy.set`: the bot's own say over when its chats close and when their agents stop.
import { BotChatPolicySet } from '../../../../shared/rpc-contract/bots-params'
import { setBotChatPolicy } from '../../../bots/bot-chat-policy'
import { noteInChat } from '../../../bots/bot-chat-status-line'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

const BOT_CHAT_POLICY_SET_METHOD = defineMethod({
  name: 'bots.chatPolicy.set',
  ...notShared('workspace'),
  params: BotChatPolicySet,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    // A session id names a chat only on its own host, so a paired client's claim names none.
    const caller = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
    // A look only reads, so it can't change how long chats live.
    if (caller && runtime.lookAround.botOfLook(caller)) {
      throw new InvalidArgumentError('Looking around can only read.')
    }
    const bot = params.botId
      ? runtime.bots.list().find((entry) => entry.id === params.botId)
      : caller
        ? botOfSession(runtime.bots, caller)
        : null
    if (!bot) {
      throw new InvalidArgumentError('Name the bot with --bot, or run this from the bot’s chat.')
    }
    if (params.autoClose === undefined && params.idleStopMinutes === undefined) {
      throw new InvalidArgumentError('Pass --auto-close, --idle-shutdown, or both.')
    }
    const { bot: saved, change } = await setBotChatPolicy(runtime.bots, bot.id, {
      ...(params.autoClose !== undefined ? { autoClose: params.autoClose } : {}),
      ...(params.idleStopMinutes !== undefined ? { idleStopMinutes: params.idleStopMinutes } : {})
    })
    noteInChat(caller, change)
    return {
      bot: saved.name,
      change,
      autoClose: saved.chatAutoClose ?? 'on-item-done',
      idleStopMinutes: saved.chatIdleStopMinutes ?? null
    }
  }
})

export const BOT_CHAT_POLICY_METHODS = [BOT_CHAT_POLICY_SET_METHOD]
