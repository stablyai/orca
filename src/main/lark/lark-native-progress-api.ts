import type { LarkProgressRecovery } from './lark-progress-recovery'
import {
  asLarkRecord,
  asLarkString,
  isLarkTransientError,
  isLarkAuthError,
  LarkApiError,
  LarkQuotaPausedError,
  type LarkHttpTransport
} from './lark-http-transport'

const requestOptions = { progress: true, maxRateLimitRetries: 0, timeoutMs: 5000 }

export class LarkNativeProgressApi {
  private recovery?: LarkProgressRecovery
  private timer?: ReturnType<typeof setTimeout>
  private retrying = false
  private wakePending = false
  private detachRecovery?: () => void
  private stopped = false
  private retryDelayMs = 5000
  constructor(private readonly transport: LarkHttpTransport) {}

  attach(store: LarkProgressRecovery): void {
    this.detachRecovery?.()
    this.recovery = store
    if (!this.stopped) {
      this.detachRecovery = store.onRetryable(this.transport.appId, (error) =>
        this.scheduleRetry(error)
      )
    }
  }

  recover(store: LarkProgressRecovery): void {
    this.attach(store)
    this.retryPending()
  }

  stop(): void {
    this.stopped = true
    this.wakePending = false
    this.detachRecovery?.()
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private retryPending(): void {
    if (this.stopped || this.timer || !this.recovery) {
      return
    }
    if (this.retrying) {
      this.wakePending = true
      return
    }
    this.retrying = true
    void this.recovery
      .retry(
        this.transport.appId,
        (id, message, reason) => {
          if (this.stopped) {
            throw new Error('Feishu progress client stopped')
          }
          return this.complete(id, message, reason)
        },
        () => this.stopped
      )
      .then((failure) => {
        if (failure) {
          this.scheduleRetry(failure.error)
        } else {
          this.retryDelayMs = 5000
        }
      })
      .finally(() => {
        this.retrying = false
        if (this.wakePending) {
          this.wakePending = false
          this.retryPending()
        }
      })
  }

  private scheduleRetry(error: unknown): void {
    if (this.stopped || this.timer) {
      return
    }
    const pauseMs =
      error instanceof LarkQuotaPausedError
        ? error.resumeAt - Date.now()
        : error instanceof LarkApiError
          ? (error.retryAfterSec ?? 0) * 1000
          : 0
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        this.retryPending()
      },
      Math.max(this.retryDelayMs, pauseMs)
    )
    this.timer.unref?.()
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, 300_000)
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
    } catch (error) {
      if (isLarkTransientError(error) || isLarkAuthError(error) || this.stopped) {
        this.recovery?.defer(this.transport.appId, cotId, reason, error)
      } else {
        this.closed(cotId)
      }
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
