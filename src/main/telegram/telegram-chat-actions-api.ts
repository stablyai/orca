// Bot API calls that read a chat or change a message already in it: captions, pins and getChat.
import { TelegramApiError, type TelegramChat, type TelegramMessage } from './telegram-api-types'
import type { TelegramHttpTransport } from './telegram-http-transport'

type MessageAddress = { chatId: number | string; messageId: number; signal?: AbortSignal }

export type TelegramMessageBody = { text: string; parseMode?: 'HTML' }

/** Sends the HTML, or the same words plain when Telegram can't read it. */
export async function withHtmlFallback<T>(
  { html, plainFallback }: { html: string; plainFallback: string },
  send: (body: TelegramMessageBody) => Promise<T>
): Promise<T> {
  try {
    return await send({ text: html, parseMode: 'HTML' })
  } catch (error) {
    if (error instanceof TelegramApiError && error.kind === 'entity_parse') {
      return send({ text: plainFallback })
    }
    throw error
  }
}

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
