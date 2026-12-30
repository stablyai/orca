import {
  botCustomEmojiImageType,
  BotCustomEmojiNameSchema
} from '#shared/bots/emoji/bot-custom-emoji'
import { getGitHubEmojiNames } from '#shared/markdown/chat-emoji-shortcodes'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'

/** Checked here as on the host: a paired server closes the connection on a file over its request limit. */
export async function addBotEmoji(bot: BotRef, name: string, file: Blob): Promise<void> {
  if (!BotCustomEmojiNameSchema.safeParse(name).success) {
    throw new Error('bot_emoji_name')
  }
  // Chat draws these names as the standard emoji, so a picture there would mean two things.
  if (getGitHubEmojiNames().has(name)) {
    throw new Error('bot_emoji_standard_name')
  }
  if (!botCustomEmojiImageType(new Uint8Array(await file.arrayBuffer()))) {
    throw new Error('bot_emoji_invalid')
  }
  const image = await blobToBase64(file)
  try {
    await callBotRpc(bot, 'bots.emoji.set', { botId: bot.id, name, image })
  } finally {
    // A lost response can follow a committed write.
    await refreshBotHost(bot.hostId)
  }
}

export async function removeBotEmoji(bot: BotRef, name: string): Promise<void> {
  try {
    await callBotRpc(bot, 'bots.emoji.remove', { botId: bot.id, name })
  } finally {
    await refreshBotHost(bot.hostId)
  }
}
