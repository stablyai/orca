// Bot API calls that read a chat or change a message already in it: captions, pins and getChat.
import type { TelegramChat, TelegramMessage } from './telegram-api-types'
import type { TelegramHttpTransport } from './telegram-http-transport'

type MessageAddress = { chatId: number | string; messageId: number; signal?: AbortSignal }

export class TelegramChatActionsApi {
  constructor(protected readonly transport: TelegramHttpTransport) {}

  editMessageCaption(
    params: MessageAddress & { caption: string; parseMode?: 'HTML' }
  ): Promise<TelegramMessage | boolean> {
    return this.transport.callJson(
      'editMessageCaption',
      {
        chat_id: params.chatId,
        message_id: params.messageId,
        caption: params.caption,
        ...(params.parseMode ? { parse_mode: params.parseMode } : {})
      },
      params.signal
    )
  }

  /** Pins without notifying everyone in the chat. */
  pinChatMessage(params: MessageAddress): Promise<boolean> {
    return this.transport.callJson(
      'pinChatMessage',
      { chat_id: params.chatId, message_id: params.messageId, disable_notification: true },
      params.signal
    )
  }

  unpinChatMessage(params: MessageAddress): Promise<boolean> {
    return this.transport.callJson(
      'unpinChatMessage',
      { chat_id: params.chatId, message_id: params.messageId },
      params.signal
    )
  }

  getChat(chatId: number | string, signal?: AbortSignal): Promise<TelegramChat> {
    return this.transport.callJson('getChat', { chat_id: chatId }, signal)
  }
}
