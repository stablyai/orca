// One long-poll loop per WeChat bot: getupdates with the persisted cursor, inbound messages out,
// state back with bounded backoff. Stops cleanly when the host stops or the bot disconnects.
import {
  WECHAT_POLL_STATES,
  type WechatPollState
} from '../../shared/connector-bot-wechat-contract'
import type { WechatApiClient } from './wechat-api-client'
import { isStaleWechatTokenError } from './wechat-api-client'
import type { WechatStateStore } from './wechat-state-store'

const RETRY_DELAY_MS = 2_000
const BACKOFF_AFTER_CONSECUTIVE_FAILURES = 3
const MAX_BACKOFF_MS = 5 * 60_000

export type WechatInboundMessage = {
  wechatBotId: string
  messageId: string
  fromUserId: string
  text: string
  contextToken?: string
}

export type WechatPollerDeps = {
  wechatBotId: string
  client: WechatApiClient
  stateStore: WechatStateStore
  onInbound: (message: WechatInboundMessage) => Promise<void>
  onStateChanged?: (state: WechatPollState, error?: string) => void
  now?: () => number
}

type PollerStatus = {
  state: WechatPollState
  error?: string
}

export class WechatPoller {
  private readonly deps: WechatPollerDeps
  private readonly abort = new AbortController()
  private running: Promise<void> | null = null
  private status: PollerStatus = { state: 'connecting' }
  private stopped = false

  constructor(deps: WechatPollerDeps) {
    this.deps = deps
  }

  get pollState(): WechatPollState {
    return this.status.state
  }

  get lastError(): string | undefined {
    return this.status.error
  }

  start(): void {
    if (this.stopped || this.running) {
      return
    }
    this.setStatus('connecting')
    this.running = this.loop().finally(() => {
      this.running = null
    })
  }

  stop(): void {
    this.stopped = true
    this.abort.abort()
  }

  /** The loop, one iteration per line; a rejection ends it and the host reconnects via connectBot. */
  private async loop(): Promise<void> {
    let consecutiveFailures = 0
    let backoffMs = RETRY_DELAY_MS
    while (!this.abort.signal.aborted) {
      try {
        const resp = await this.deps.client.getUpdates(
          this.deps.stateStore.getUpdatesBuf(this.deps.wechatBotId),
          { abortSignal: this.abort.signal }
        )
        if (resp.get_updates_buf) {
          this.deps.stateStore.setGetUpdatesBuf(this.deps.wechatBotId, resp.get_updates_buf)
        }
        consecutiveFailures = 0
        backoffMs = RETRY_DELAY_MS
        if (this.status.state !== 'connected') {
          this.setStatus('connected')
        }
        for (const message of resp.msgs ?? []) {
          await this.handleMessage(message)
        }
      } catch (error) {
        if (this.abort.signal.aborted) {
          return
        }
        consecutiveFailures += 1
        if (isStaleWechatTokenError(error)) {
          this.setStatus('auth_error', error instanceof Error ? error.message : String(error))
          // The server paused this bot's session; a fresh token is the only way out.
          return
        }
        this.setStatus('reconnecting', error instanceof Error ? error.message : String(error))
        if (consecutiveFailures >= BACKOFF_AFTER_CONSECUTIVE_FAILURES) {
          backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2)
          consecutiveFailures = 0
        }
        await sleep(backoffMs, this.abort.signal).catch(() => undefined)
      }
    }
  }

  private async handleMessage(message: {
    message_id?: string | number
    from_user_id?: string | number
    message_type?: number
    item_list?: { type?: number; text_item?: { text?: string } }[]
    context_token?: string
  }): Promise<void> {
    // Only USER messages from a user id; the bot's own sends come back as message_type 2.
    if (message.message_type !== undefined && message.message_type !== 1) {
      return
    }
    const fromUserId =
      message.from_user_id === undefined ? undefined : String(message.from_user_id).trim()
    const messageId =
      message.message_id === undefined ? undefined : String(message.message_id).trim()
    if (!fromUserId || !messageId) {
      return
    }
    if (this.deps.stateStore.isSeen(this.deps.wechatBotId, messageId)) {
      return
    }
    const text = (message.item_list ?? [])
      .filter((item) => item.type === 1 || item.text_item)
      .map((item) => item.text_item?.text ?? '')
      .filter((part) => part.length > 0)
      .join('\n')
      .trim()
    this.deps.stateStore.markSeen(this.deps.wechatBotId, messageId)
    if (!text) {
      return
    }
    if (message.context_token) {
      this.deps.stateStore.setContextToken(this.deps.wechatBotId, fromUserId, message.context_token)
    }
    await this.deps.onInbound({
      wechatBotId: this.deps.wechatBotId,
      messageId,
      fromUserId,
      text,
      ...(message.context_token ? { contextToken: message.context_token } : {})
    })
  }

  private setStatus(state: WechatPollState, error?: string): void {
    this.status = { state, ...(error ? { error } : {}) }
    this.deps.onStateChanged?.(state, error)
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
  })
}

export { WECHAT_POLL_STATES }
