import { asLarkRecord, asLarkString, type LarkHttpTransport } from './lark-http-transport'

const requestOptions = { maxRateLimitRetries: 0, timeoutMs: 5000 }

export class LarkNativeProgressApi {
  constructor(private readonly transport: LarkHttpTransport) {}

  async create(chatId: string, originMessageId?: string) {
    const result = await this.transport.authedJson(
      'POST',
      '/open-apis/im/v1/message_cot?receive_id_type=chat_id',
      {
        receive_id: chatId,
        ...(originMessageId ? { origin_message_id: originMessageId, reply_in_thread: true } : {})
      },
      requestOptions
    )
    const data = asLarkRecord(result.data)
    const cotId = asLarkString(data?.cot_id)
    const messageId = asLarkString(data?.message_id)
    if (!cotId || !messageId) {
      throw new Error('Missing Feishu progress identifiers')
    }
    return { cotId, messageId }
  }

  async append(
    cotId: string,
    messageId: string,
    events: readonly { event_type: string; timestamp: number; content: string }[]
  ): Promise<void> {
    await this.transport.authedJson(
      'PUT',
      '/open-apis/im/v1/message_cot',
      { cot_id: cotId, message_id: messageId, events },
      requestOptions
    )
  }

  async fail(cotId: string, messageId: string): Promise<void> {
    await this.transport.authedJson(
      'POST',
      `/open-apis/im/v1/message_cot/complete/${encodeURIComponent(cotId)}?message_id=${encodeURIComponent(messageId)}&reason=error`,
      undefined,
      requestOptions
    )
  }
}
