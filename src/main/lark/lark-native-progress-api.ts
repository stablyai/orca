import type { LarkProgressRecovery } from './lark-progress-recovery'
import { asLarkRecord, asLarkString, type LarkHttpTransport } from './lark-http-transport'

const requestOptions = { progress: true, maxRateLimitRetries: 0, timeoutMs: 5000 }

export class LarkNativeProgressApi {
  private recovery?: LarkProgressRecovery
  constructor(private readonly transport: LarkHttpTransport) {}

  recover(store: LarkProgressRecovery): void {
    this.recovery = store
    this.retryPending()
  }

  private retryPending(): void {
    void this.recovery?.retry(this.transport.appId, (id, message, reason) =>
      this.complete(id, message, reason)
    )
  }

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
    this.retryPending()
    this.recovery?.opened(this.transport.appId, cotId, messageId)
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

  closed(cotId: string): void {
    this.recovery?.closed(this.transport.appId, cotId)
  }

  async finish(cotId: string, messageId: string, reason: 'done' | 'error'): Promise<void> {
    try {
      await this.complete(cotId, messageId, reason)
      this.closed(cotId)
    } catch {
      this.recovery?.defer(this.transport.appId, cotId, reason)
    }
  }

  private async complete(
    cotId: string,
    messageId: string,
    reason: 'done' | 'error'
  ): Promise<void> {
    await this.transport.authedJson(
      'POST',
      `/open-apis/im/v1/message_cot/complete/${encodeURIComponent(cotId)}?message_id=${encodeURIComponent(messageId)}&reason=${reason}`,
      undefined,
      requestOptions
    )
  }
}
