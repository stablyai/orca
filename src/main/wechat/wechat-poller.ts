// One long-poll loop per WeChat bot: getupdates with the persisted cursor, inbound messages out,
// state back with bounded backoff. Stops cleanly when the host stops or the bot disconnects.
import {
  WECHAT_POLL_STATES,
  type WechatPollState
} from '../../shared/connector-bot-wechat-contract'
import type { WechatApiClient } from './wechat-api-client'
import { isStaleWechatTokenError, type WechatInboundMedia } from './wechat-api-client'
import type { WechatStateStore } from './wechat-state-store'
import type { WechatInboundOutcome } from './wechat-router'

const RETRY_DELAY_MS = 2_000
const BACKOFF_AFTER_CONSECUTIVE_FAILURES = 3
const MAX_BACKOFF_MS = 5 * 60_000
// iLink's -14 is a one-hour account session pause, not a revoked token: the same token resumes.
const STALE_SESSION_PAUSE_MS = 60 * 60 * 1000

/** One inbound media item, as the attachment pipeline wants it: kind, optional name, CDN locator. */
export type WechatInboundMediaItem = {
  kind: 'image' | 'audio' | 'file'
  name?: string
  /** The image form's own AES key, when media carries none. */
  aesKey?: string
  media: WechatInboundMedia
}

export type WechatInboundMessage = {
  wechatBotId: string
  messageId: string
  fromUserId: string
  text: string
  media?: WechatInboundMediaItem[]
  contextToken?: string
}

export type WechatPollerDeps = {
  wechatBotId: string
  client: WechatApiClient
  stateStore: WechatStateStore
  onInbound: (message: WechatInboundMessage) => Promise<WechatInboundOutcome>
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
        if (this.status.state !== 'connected') {
          this.setStatus('connected')
        }
        let refused = false
        for (const message of resp.msgs ?? []) {
          // A stop mid-batch fences the remainder: the successor owns the account now, so an
          // item the predecessor fetched must not reach its conversation or automation.
          if (this.stopped) {
            break
          }
          const outcome = await this.handleMessage(message)
          // A temporary seam/client refusal keeps the cursor where it was, so the message is
          // re-delivered instead of lost to a batch that advanced past it.
          if (outcome === 'refused') {
            refused = true
          }
        }
        // Backoff resets only once the whole batch is admitted: a message that keeps throwing
        // must keep growing the delay instead of retrying the same batch every two seconds.
        consecutiveFailures = 0
        backoffMs = RETRY_DELAY_MS
        // The cursor moves only after the batch is admitted; a failure above retries the whole
        // batch, and a message marked seen is one that reached the conversation.
        // A stopped poller (a replacement took over) must not commit its older cursor over the
        // newer one.
        if (resp.get_updates_buf && !this.stopped && !refused) {
          this.deps.stateStore.setGetUpdatesBuf(this.deps.wechatBotId, resp.get_updates_buf)
        }
      } catch (error) {
        if (this.abort.signal.aborted) {
          return
        }
        consecutiveFailures += 1
        if (isStaleWechatTokenError(error)) {
          // The server paused this bot's session for about an hour; wait it out and poll again
          // with the same token, so monitoring resumes without a re-setup.
          this.setStatus('reconnecting', error instanceof Error ? error.message : String(error))
          await sleep(STALE_SESSION_PAUSE_MS, this.abort.signal).catch(() => undefined)
          continue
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
    group_id?: string
    item_list?: {
      type?: number
      text_item?: { text?: string }
      image_item?: { media?: WechatInboundMedia; aeskey?: string }
      voice_item?: { media?: WechatInboundMedia }
      file_item?: { file_name?: string; media?: WechatInboundMedia }
    }[]
    context_token?: string
  }): Promise<WechatInboundOutcome> {
    // Only USER messages from a user id; the bot's own sends come back as message_type 2.
    if (message.message_type !== undefined && message.message_type !== 1) {
      return 'ignored'
    }
    // v1 answers direct chats only; a group_id means the message came from a group, so it is
    // refused before its context is stored or it is dispatched as a private prompt.
    if (message.group_id) {
      return 'ignored'
    }
    const fromUserId =
      message.from_user_id === undefined ? undefined : String(message.from_user_id).trim()
    const messageId =
      message.message_id === undefined ? undefined : String(message.message_id).trim()
    if (!fromUserId || !messageId) {
      return 'ignored'
    }
    if (this.deps.stateStore.isSeen(this.deps.wechatBotId, messageId)) {
      return 'ignored'
    }
    const text = (message.item_list ?? [])
      .filter((item) => item.type === 1 || item.text_item)
      .map((item) => item.text_item?.text ?? '')
      .filter((part) => part.length > 0)
      .join('\n')
      .trim()
    const media = this.extractMedia(message.item_list)
    if (!text && media.length === 0) {
      // An intentional terminal rejection: nothing to admit, so it is never retried.
      this.deps.stateStore.markSeen(this.deps.wechatBotId, messageId)
      return 'ignored'
    }
    const outcome = await this.deps.onInbound({
      wechatBotId: this.deps.wechatBotId,
      messageId,
      fromUserId,
      text,
      ...(media.length ? { media } : {}),
      ...(message.context_token ? { contextToken: message.context_token } : {})
    })
    // Context is stored only for admitted senders: a rejected sender must not leave an entry in
    // the per-sender map, and a refused conversation must not consume the retryable seen mark.
    // A stop mid-delivery commits nothing either, so both context writes check it as well.
    if (outcome === 'admitted' && message.context_token && !this.stopped) {
      this.deps.stateStore.setContextToken(this.deps.wechatBotId, fromUserId, message.context_token)
      this.deps.stateStore.setMessageContextToken(
        this.deps.wechatBotId,
        messageId,
        message.context_token
      )
    }
    // Seen only after the message is admitted; a failure above leaves it retryable. A stopped
    // poller commits nothing, so a replacement's newer state stands.
    if (outcome === 'admitted' && !this.stopped) {
      this.deps.stateStore.markSeen(this.deps.wechatBotId, messageId)
    }
    return outcome
  }

  private extractMedia(
    itemList:
      | {
          type?: number
          text_item?: { text?: string }
          image_item?: { media?: WechatInboundMedia; aeskey?: string }
          voice_item?: { media?: WechatInboundMedia }
          file_item?: { file_name?: string; media?: WechatInboundMedia }
        }[]
      | undefined
  ): WechatInboundMediaItem[] {
    const out: WechatInboundMediaItem[] = []
    for (const item of itemList ?? []) {
      if (item.image_item?.media) {
        out.push({
          kind: 'image',
          media: item.image_item.media,
          ...(item.image_item.aeskey ? { aesKey: item.image_item.aeskey } : {})
        })
      } else if (item.voice_item?.media) {
        out.push({ kind: 'audio', media: item.voice_item.media })
      } else if (item.file_item?.media) {
        out.push({
          kind: 'file',
          ...(item.file_item.file_name ? { name: item.file_item.file_name } : {}),
          media: item.file_item.media
        })
      }
    }
    return out
  }

  private setStatus(state: WechatPollState, error?: string): void {
    this.status = { state, ...(error ? { error } : {}) }
    this.deps.onStateChanged?.(state, error)
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export { WECHAT_POLL_STATES }
