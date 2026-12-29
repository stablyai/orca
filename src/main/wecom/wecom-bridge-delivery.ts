// What WeCom gets: the turn a message starts, and a proactive Markdown message.
import { wecomReplyAccount, type WeComPlace } from '#shared/connector-bot-wecom-contract'
import type { ConnectorStartInput } from '../external-conversations/external-conversation-types'
import type { WeComRoutedMessage } from './wecom-router'

export function buildWecomStartInput(
  routed: WeComRoutedMessage,
  text: string = routed.text,
  images: readonly string[] = []
): ConnectorStartInput {
  return {
    agent: routed.bot.agent,
    target: { kind: 'bot', botId: routed.bot.id },
    prompt: text,
    asker: {
      userId: routed.message.senderId,
      role: routed.role,
      place: {
        kind: routed.isGroup ? 'group_message' : 'direct_message',
        id: routed.isGroup ? 'WeCom group' : 'WeCom'
      },
      text,
      context: []
    },
    reply: { account: wecomReplyAccount(routed.wecomBotId) },
    ...(images.length > 0 ? { images } : {})
  }
}

const wecomChatId = (place: WeComPlace): string =>
  place.chatType === 'group' ? place.chatId : place.userId

/** `aibot_send_msg` is addressed by `chatid`: a group's chatid, or the person's userid in a single chat. */
export function wecomSendBody(
  place: WeComPlace,
  markdown: string
): {
  chatid: string
  msgtype: 'markdown'
  markdown: { content: string }
} {
  return {
    chatid: wecomChatId(place),
    msgtype: 'markdown',
    markdown: { content: markdown }
  }
}

/** A media message names the media_id that the three-step upload returned (documents 101837/101838). */
export function wecomMediaSendBody(
  place: WeComPlace,
  kind: 'image' | 'file',
  mediaId: string
): {
  chatid: string
  msgtype: 'image' | 'file'
  image?: { media_id: string }
  file?: { media_id: string }
} {
  return {
    chatid: wecomChatId(place),
    msgtype: kind,
    ...(kind === 'image' ? { image: { media_id: mediaId } } : { file: { media_id: mediaId } })
  }
}
