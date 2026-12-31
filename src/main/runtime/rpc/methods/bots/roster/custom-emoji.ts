// The bot's custom emoji: its owner's desktop adds, removes and draws them. Teammates and phones see `:name:`.
import { BotEmojiRead, BotEmojiRemove, BotEmojiSet } from '#shared/rpc-contract/bot-emoji-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod, notShared } from '../../../core'

export const BOT_EMOJI_METHODS = [
  defineMethod({
    name: 'bots.emoji.set',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotEmojiSet,
    handler: async ({ botId, name, image }, { runtime }) => ({
      bot: await runtime.parts.bots.records.customEmoji.set(
        botId,
        name,
        Buffer.from(image, 'base64')
      )
    })
  }),
  defineMethod({
    name: 'bots.emoji.remove',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotEmojiRemove,
    handler: async ({ botId, name }, { runtime }) => ({
      bot: await runtime.parts.bots.records.customEmoji.remove(botId, name)
    })
  }),
  defineMethod({
    name: 'bots.emoji.read',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotEmojiRead,
    handler: async ({ botId, version }, { runtime }) => {
      const read = await runtime.parts.bots.records.customEmoji.read(botId, version)
      return (read && {
        type: read.type,
        image: read.image.toString('base64')
      }) satisfies RpcResultByMethod['bots.emoji.read']
    }
  })
]
