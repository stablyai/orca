// Throttled, single-in-flight Telegram sendMessageDraft streamer and failure backoff.
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { formatTelegramDraftPreview } from './telegram-draft-preview'

export {
  buildSendMessageDraftPayload,
  extractLiveAssistantProse,
  formatActivityDraftText,
  formatTelegramDraftPreview,
  sliceTailAtCodeUnitLimit
} from './telegram-draft-preview'

// Stays under Telegram's 40/30s peer budget shared with sendChatAction (~27 drafts + ~7 typing).
export const DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS = 1_100
// Re-sends the active draft before Telegram's 30s ephemeral preview expires during silent tool phases.
export const DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS = 20_000

const UNSUPPORTED_METHOD_RE = /unknown method|method not found|not available/i
const METHOD_UNSUPPORTED_BACKOFF_MS = 10 * 60_000
const CHAT_FAILURE_BACKOFF_MS = 60_000
const TRANSIENT_FAILURE_BACKOFF_MS = 15_000
const MIN_RATE_LIMIT_BACKOFF_SEC = 5

/** Per-bot and per-chat cooldown windows after sendMessageDraft failures. */
export class TelegramDraftBackoff {
  private readonly botUntil = new Map<string, number>()
  private readonly chatUntil = new Map<string, number>()

  isBackedOff(telegramBotId: string, chatId: number, now: number): boolean {
    const botDeadline = this.botUntil.get(telegramBotId)
    if (botDeadline !== undefined) {
      if (now < botDeadline) {
        return true
      }
      this.botUntil.delete(telegramBotId)
    }
    const chatKey = `${telegramBotId}:${chatId}`
    const chatDeadline = this.chatUntil.get(chatKey)
    if (chatDeadline !== undefined) {
      if (now < chatDeadline) {
        return true
      }
      this.chatUntil.delete(chatKey)
    }
    return false
  }

  recordFailure(telegramBotId: string, chatId: number, error: unknown, now: number): void {
    const chatKey = `${telegramBotId}:${chatId}`
    const setUntil = (map: Map<string, number>, key: string, until: number): void => {
      map.set(key, Math.max(map.get(key) ?? 0, until))
    }
    if (error instanceof TelegramApiError) {
      const code = error.errorCode ?? error.httpStatus
      if (error.kind === 'rate_limit') {
        const retrySec = Math.max(
          error.retryAfterSec ?? MIN_RATE_LIMIT_BACKOFF_SEC,
          MIN_RATE_LIMIT_BACKOFF_SEC
        )
        setUntil(this.botUntil, telegramBotId, now + retrySec * 1000)
        return
      }
      if (code === 404 || UNSUPPORTED_METHOD_RE.test(error.description)) {
        setUntil(this.botUntil, telegramBotId, now + METHOD_UNSUPPORTED_BACKOFF_MS)
        return
      }
      if (code === 400 || code === 403) {
        setUntil(this.chatUntil, chatKey, now + CHAT_FAILURE_BACKOFF_MS)
        return
      }
    }
    setUntil(this.chatUntil, chatKey, now + TRANSIENT_FAILURE_BACKOFF_MS)
  }

  clearBot(telegramBotId?: string): void {
    if (!telegramBotId) {
      this.botUntil.clear()
      this.chatUntil.clear()
      return
    }
    this.botUntil.delete(telegramBotId)
    const prefix = `${telegramBotId}:`
    for (const key of this.chatUntil.keys()) {
      if (key.startsWith(prefix)) {
        this.chatUntil.delete(key)
      }
    }
  }
}

export type TelegramDraftStreamOptions = {
  client: TelegramBotApiClient
  chatId: number
  draftId: number
  messageThreadId?: number
  canStop?: boolean
  throttleMs?: number
  keepAliveMs?: number
  now: () => number
  isBackedOff?: () => boolean
  onDisabled?: () => void
  onError?: (error: unknown) => void
}

/** Streams throttled partial updates for one active private turn with a single in-flight guard. */
export class TelegramDraftStream {
  readonly draftId: number
  private readonly throttleMs: number
  private readonly keepAliveMs: number
  private readonly abortController = new AbortController()
  private pendingText: string | null = null
  private lastSentText: string | null = null
  private lastSentAt: number | null = null
  private inFlight = false
  private inFlightPromise: Promise<void> | null = null
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private keepAliveTimer: ReturnType<typeof setTimeout> | undefined
  private disabled = false
  private stopped = false
  private sentCount = 0

  constructor(private readonly options: TelegramDraftStreamOptions) {
    this.draftId = options.draftId
    this.throttleMs = Math.max(0, options.throttleMs ?? DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS)
    this.keepAliveMs = Math.max(0, options.keepAliveMs ?? DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS)
  }

  get isDisabled(): boolean {
    return this.disabled || this.stopped || Boolean(this.options.isBackedOff?.())
  }

  get hasSent(): boolean {
    return this.sentCount > 0
  }

  update(text: string): void {
    if (this.stopped || this.disabled || this.disableIfBackedOff()) {
      return
    }
    const normalized = text.trim()
    if (!normalized) {
      return
    }
    if (
      normalized === this.pendingText ||
      (this.pendingText === null && normalized === this.lastSentText)
    ) {
      return
    }
    this.pendingText = normalized
    if (this.inFlight) {
      return
    }
    const elapsed =
      this.lastSentAt === null ? this.throttleMs : this.options.now() - this.lastSentAt
    if (elapsed >= this.throttleMs) {
      this.clearTimers()
      this.startFlush()
    } else if (!this.flushTimer) {
      this.scheduleFlush(Math.max(1, this.throttleMs - elapsed))
    }
  }

  /** Stops streaming immediately, cancels pending timers, aborts in-flight HTTP, and waits for settle. */
  stop(): Promise<void> {
    this.stopped = true
    this.pendingText = null
    this.clearTimers()
    this.abortController.abort()
    return this.inFlightPromise ?? Promise.resolve()
  }

  private disableIfBackedOff(): boolean {
    if (!this.options.isBackedOff?.()) {
      return false
    }
    this.disabled = true
    this.pendingText = null
    this.clearTimers()
    this.options.onDisabled?.()
    return true
  }

  private scheduleFlush(delayMs: number): void {
    this.clearTimers()
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      if (!this.stopped && !this.disabled && !this.inFlight) {
        this.startFlush()
      }
    }, delayMs)
    this.flushTimer.unref?.()
  }

  private scheduleKeepAlive(): void {
    clearTimeout(this.keepAliveTimer)
    this.keepAliveTimer = undefined
    if (
      this.stopped ||
      this.disabled ||
      this.inFlight ||
      this.flushTimer ||
      this.keepAliveMs <= 0 ||
      this.lastSentText === null ||
      this.disableIfBackedOff()
    ) {
      return
    }
    const delayMs =
      this.lastSentAt === null
        ? this.keepAliveMs
        : Math.max(1, this.keepAliveMs - (this.options.now() - this.lastSentAt))
    this.keepAliveTimer = setTimeout(() => {
      this.keepAliveTimer = undefined
      if (!this.stopped && !this.disabled && !this.inFlight && this.lastSentText !== null) {
        this.startFlush(this.lastSentText)
      }
    }, delayMs)
    this.keepAliveTimer.unref?.()
  }

  private clearTimers(): void {
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    clearTimeout(this.keepAliveTimer)
    this.keepAliveTimer = undefined
  }

  private startFlush(keepAliveText?: string): void {
    if (this.stopped || this.disabled || this.inFlight || this.disableIfBackedOff()) {
      return
    }
    const isKeepAlive = this.pendingText === null && keepAliveText !== undefined
    const next = this.pendingText ?? keepAliveText
    if (next === undefined) {
      this.scheduleKeepAlive()
      return
    }
    this.pendingText = null
    if (!isKeepAlive && next === this.lastSentText) {
      this.scheduleKeepAlive()
      return
    }
    const preview = formatTelegramDraftPreview(next)
    if (!preview.html && !preview.plain) {
      this.scheduleKeepAlive()
      return
    }
    clearTimeout(this.keepAliveTimer)
    this.keepAliveTimer = undefined
    this.inFlight = true
    const run = this.options.client
      .sendMessageDraftWithHtmlFallback({
        chatId: this.options.chatId,
        draftId: this.draftId,
        messageThreadId: this.options.messageThreadId,
        html: preview.html,
        plainFallback: preview.plain,
        canStop: this.options.canStop,
        signal: this.abortController.signal
      })
      .then((ok) => {
        if (this.stopped) {
          return
        }
        if (ok !== true) {
          throw new TelegramApiError({
            method: 'sendMessageDraft',
            httpStatus: 200,
            description: 'sendMessageDraft returned false'
          })
        }
        this.sentCount += 1
        this.lastSentText = next
        this.lastSentAt = this.options.now()
        if (this.pendingText === next) {
          this.pendingText = null
        }
      })
      .catch((error: unknown) => {
        if (this.stopped || this.abortController.signal.aborted) {
          return
        }
        this.disabled = true
        this.pendingText = null
        this.clearTimers()
        this.options.onDisabled?.()
        this.options.onError?.(error)
      })
      .finally(() => {
        this.inFlight = false
        if (this.inFlightPromise === run) {
          this.inFlightPromise = null
        }
        if (this.stopped || this.disabled || this.disableIfBackedOff()) {
          return
        }
        if (this.pendingText !== null && this.pendingText !== this.lastSentText) {
          const wait =
            this.lastSentAt === null
              ? 0
              : Math.max(0, this.throttleMs - (this.options.now() - this.lastSentAt))
          if (wait === 0) {
            this.startFlush()
          } else if (!this.flushTimer) {
            this.scheduleFlush(wait)
          }
          return
        }
        this.scheduleKeepAlive()
      })
    this.inFlightPromise = run
  }
}
