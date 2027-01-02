// Single-poller-per-token getUpdates long-polling manager with persisted offset and conflict/auth halts.
import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
import type { TelegramPollState } from '#shared/connector-bot-telegram-contract'
import { errorMessage } from '#shared/errors/error-message'
import { abortableDelay } from './telegram-abortable-delay'
import { ALBUM_POLL_MS, foldTelegramAlbums, type TelegramAlbumWaits } from './telegram-albums'
import {
  redactTelegramTokenFromText,
  TelegramApiError,
  type TelegramUpdate
} from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramStateStore } from './telegram-state-store'
import { telegramConnectorOn } from './telegram-switch'

const TELEGRAM_POLL_ALLOWED_UPDATES = ['message', 'callback_query'] as const

const MAX_DIAGNOSTIC_HISTORY = 20
const MAX_HANDLER_ATTEMPTS = 3
// A 409 can be our own old request reaching Telegram late; a real second poller keeps causing them.
const MAX_CONFLICT_RETRIES = 3
// Polls also succeed between the 409s of two pollers taking turns, so only a quiet time clears the count.
const CONFLICT_QUIET_MS = 120_000

export type TelegramStateTransition = {
  at: string
  from: TelegramPollState
  to: TelegramPollState
  reason?: string
}

export type TelegramSanitizedApiError = {
  at: string
  method: string
  httpStatus: number
  errorCode?: number
  kind: TelegramApiError['kind']
}

type TelegramPollerTarget = {
  telegramBotId: string
  botId: string
  botToken: string
  botUsername: string
  apiBaseUrl?: string
}

export type TelegramPollerDiagnosticsSnapshot = {
  pollState: TelegramPollState
  lastError?: string
  transitions: TelegramStateTransition[]
  apiErrors: TelegramSanitizedApiError[]
}

type ActivePoller = {
  target: TelegramPollerTarget
  client: TelegramBotApiClient
  controller: AbortController
  state: TelegramPollState
  running: boolean
  failed?: { id: number; count: number }
  lastError?: string
  transitions: TelegramStateTransition[]
  apiErrors: TelegramSanitizedApiError[]
  promise: Promise<void>
}

export type TelegramPollerManagerOptions = {
  stateStore: TelegramStateStore
  onUpdate: (t: TelegramPollerTarget, u: TelegramUpdate, signal: AbortSignal) => Promise<void>
  onStateChange?: (telegramBotId: string, state: TelegramPollState, lastError?: string) => void
  pollTimeoutSec?: number
  baseBackoffMs?: number
  maxBackoffMs?: number
  fetchFn?: typeof fetch
  allowWhenSwitchOff?: boolean
}

export class TelegramPollerManager {
  private readonly pollers = new Map<string, ActivePoller>()
  private readonly stateStore: TelegramStateStore
  private readonly onUpdate: TelegramPollerManagerOptions['onUpdate']
  private readonly onStateChange: TelegramPollerManagerOptions['onStateChange']
  private readonly pollTimeoutSec: number
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly fetchFn: typeof fetch | undefined
  private readonly allowWhenSwitchOff: boolean

  constructor(options: TelegramPollerManagerOptions) {
    this.stateStore = options.stateStore
    this.onUpdate = options.onUpdate
    this.onStateChange = options.onStateChange
    this.pollTimeoutSec = options.pollTimeoutSec ?? 30
    this.baseBackoffMs = options.baseBackoffMs ?? 1000
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000
    this.fetchFn = options.fetchFn
    this.allowWhenSwitchOff = options.allowWhenSwitchOff ?? false
  }

  startBot(target: TelegramPollerTarget): boolean {
    if (!this.allowWhenSwitchOff && !telegramConnectorOn()) {
      return false
    }
    const existing = this.pollers.get(target.telegramBotId)
    if (existing && existing.running && !existing.controller.signal.aborted) {
      if (existing.target.botToken === target.botToken) {
        return true
      }
      existing.controller.abort()
    }
    // A replaced poller may still be inside its handler; the new loop starts after it settles.
    const previous = existing?.promise.catch(() => undefined) ?? Promise.resolve()
    const controller = new AbortController()
    const client = new TelegramBotApiClient({
      token: target.botToken,
      apiBaseUrl: target.apiBaseUrl,
      fetchFn: this.fetchFn
    })
    const entry: ActivePoller = {
      target,
      client,
      controller,
      state: 'connecting',
      running: true,
      transitions: [],
      apiErrors: [],
      promise: Promise.resolve()
    }
    this.pollers.set(target.telegramBotId, entry)
    this.recordTransition(entry, 'disconnected', 'connecting', 'start')
    entry.promise = previous.then(() => this.runLoop(entry))
    return true
  }

  async stopBot(telegramBotId: string): Promise<void> {
    const entry = this.pollers.get(telegramBotId)
    if (!entry) {
      return
    }
    entry.controller.abort()
    await entry.promise.catch(() => undefined)
    if (this.pollers.get(telegramBotId) === entry) {
      this.transition(entry, 'disconnected', 'stopped')
      this.pollers.delete(telegramBotId)
    }
    await this.stateStore.flush().catch(() => undefined)
  }

  stopAll = (): Promise<void> =>
    Promise.all([...this.pollers.keys()].map((id) => this.stopBot(id))).then(() => undefined)

  getState = (id: string): TelegramPollState => this.pollers.get(id)?.state ?? 'disconnected'

  getDiagnostics(telegramBotId: string): TelegramPollerDiagnosticsSnapshot {
    const entry = this.pollers.get(telegramBotId)
    if (!entry) {
      return { pollState: 'disconnected', transitions: [], apiErrors: [] }
    }
    return {
      pollState: entry.state,
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
      transitions: [...entry.transitions],
      apiErrors: [...entry.apiErrors]
    }
  }

  private async runLoop(entry: ActivePoller): Promise<void> {
    let attempt = 0
    let consecutiveFailures = 0
    let conflicts = 0
    let lastConflictAt = 0
    let hasConnected = false
    let albumWaits: TelegramAlbumWaits = new Map()
    // Telegram repeats these while an open album holds the offset below them.
    const handled = new Set<number>()
    try {
      while (!entry.controller.signal.aborted) {
        try {
          // The saved offset is unknown until the state file is read.
          await this.stateStore.load()
          const offset = this.stateStore.getOffset(entry.target.telegramBotId)
          const updates = await entry.client.getUpdates({
            ...(offset > 0 ? { offset } : {}),
            timeout: this.pollTimeoutSec,
            timeoutMs: (this.pollTimeoutSec + 15) * 1000,
            allowedUpdates: TELEGRAM_POLL_ALLOWED_UPDATES,
            signal: entry.controller.signal
          })
          attempt = 0
          if (consecutiveFailures > 0 || entry.state !== 'connected') {
            entry.lastError = undefined
          }
          consecutiveFailures = 0
          hasConnected = true
          if (entry.state !== 'connected') {
            this.transition(entry, 'connected', 'poll_ok')
          }
          this.stateStore.followIdRestart(
            entry.target.telegramBotId,
            updates.map((u) => u.update_id)
          )
          let retry = false
          const fresh = updates.filter((u) => !handled.has(u.update_id))
          const { ready, open, waits } = foldTelegramAlbums(fresh, albumWaits)
          albumWaits = waits
          let acknowledged = 0
          for (const update of ready) {
            if (entry.controller.signal.aborted) {
              break
            }
            try {
              await this.onUpdate(entry.target, update, entry.controller.signal)
            } catch (handlerError) {
              if (entry.controller.signal.aborted) {
                break
              }
              if (handlerError instanceof DeliverAgainError) {
                retry = true
                break
              }
              entry.lastError = redactTelegramTokenFromText(errorMessage(handlerError))
              const count = entry.failed?.id === update.update_id ? entry.failed.count + 1 : 1
              entry.failed = { id: update.update_id, count }
              // Retried a few times, then skipped so one bad update cannot stall the bot.
              if (count < MAX_HANDLER_ATTEMPTS) {
                retry = true
                break
              }
              console.warn(`[telegram-poller] skipped update after ${count} failed attempts`)
            }
            if (entry.controller.signal.aborted) {
              break
            }
            const ids = open.get(update.update_id) ?? [update.update_id]
            ids.forEach((id) => handled.add(id))
            open.delete(update.update_id)
            // A folded album can have a higher ID than a waiting follow-up. Confirm only the handled prefix.
            const before = acknowledged
            while (acknowledged < updates.length && handled.has(updates[acknowledged]!.update_id)) {
              acknowledged += 1
            }
            if (acknowledged > before) {
              await this.stateStore.setOffset(
                entry.target.telegramBotId,
                updates[acknowledged - 1]!.update_id + 1
              )
            }
          }
          if (open.size === 0 && !retry) {
            handled.clear()
          }
          if (retry || open.size > 0) {
            const pauseMs = retry ? this.baseBackoffMs : ALBUM_POLL_MS
            await abortableDelay(pauseMs, entry.controller.signal)
          }
        } catch (error) {
          if (entry.controller.signal.aborted) {
            break
          }
          if (error instanceof TelegramApiError) {
            this.recordApiError(entry.target.telegramBotId, error)
            if (error.kind === 'conflict') {
              // The wall clock also runs during sleep; one set back counts as quiet.
              const now = Date.now()
              const sinceLast = now - lastConflictAt
              conflicts = sinceLast >= 0 && sinceLast < CONFLICT_QUIET_MS ? conflicts + 1 : 1
              lastConflictAt = now
              entry.lastError = 'Another app or computer is polling this Telegram bot.'
              if (conflicts > MAX_CONFLICT_RETRIES) {
                console.warn(`[telegram-poller] stopped: 409 again after ${conflicts - 1} retries`)
                this.transition(entry, 'conflict', 'http_409')
                return
              }
              console.warn(
                `[telegram-poller] 409, trying again in ${this.maxBackoffMs / 1000}s (${conflicts}/${MAX_CONFLICT_RETRIES})`
              )
              this.transition(entry, 'reconnecting', 'http_409')
              await abortableDelay(this.maxBackoffMs, entry.controller.signal)
              continue
            }
            if (error.kind === 'unauthorized') {
              entry.lastError = 'Telegram rejected this bot token.'
              this.transition(entry, 'auth_error', 'http_401')
              return
            }
            if (error.kind === 'rate_limit') {
              const delayMs = Math.max(100, (error.retryAfterSec ?? 1) * 1000)
              entry.lastError = `Rate limited (${error.retryAfterSec ?? 1}s)`
              consecutiveFailures += 1
              // Only report Reconnecting… after the bot has been connected and a retry also failed.
              if (hasConnected && consecutiveFailures >= 2) {
                this.transition(entry, 'reconnecting', 'http_429')
              }
              await abortableDelay(delayMs, entry.controller.signal)
              continue
            }
            entry.lastError = error.description
          } else {
            entry.lastError = redactTelegramTokenFromText(errorMessage(error))
          }
          attempt += 1
          consecutiveFailures += 1
          if (hasConnected && consecutiveFailures >= 2) {
            this.transition(entry, 'reconnecting', 'transient_error')
          }
          const backoff = Math.min(
            this.maxBackoffMs,
            this.baseBackoffMs * 2 ** Math.min(attempt - 1, 5)
          )
          await abortableDelay(backoff, entry.controller.signal)
        }
      }
    } finally {
      entry.running = false
    }
  }

  private transition(entry: ActivePoller, next: TelegramPollState, reason?: string): void {
    const prev = entry.state
    if (prev === next) {
      return
    }
    entry.state = next
    this.recordTransition(entry, prev, next, reason)
    this.onStateChange?.(entry.target.telegramBotId, next, entry.lastError)
  }

  private recordTransition(
    entry: ActivePoller,
    from: TelegramPollState,
    to: TelegramPollState,
    reason?: string
  ): void {
    const at = new Date().toISOString()
    entry.transitions.push({ at, from, to, ...(reason ? { reason } : {}) })
    if (entry.transitions.length > MAX_DIAGNOSTIC_HISTORY) {
      entry.transitions.splice(0, entry.transitions.length - MAX_DIAGNOSTIC_HISTORY)
    }
  }

  recordApiError(telegramBotId: string, error: TelegramApiError): void {
    const entry = this.pollers.get(telegramBotId)
    if (!entry) {
      return
    }
    entry.apiErrors.push({
      at: new Date().toISOString(),
      method: error.method,
      httpStatus: error.httpStatus,
      ...(error.errorCode !== undefined ? { errorCode: error.errorCode } : {}),
      kind: error.kind
    })
    if (entry.apiErrors.length > MAX_DIAGNOSTIC_HISTORY) {
      entry.apiErrors.splice(0, entry.apiErrors.length - MAX_DIAGNOSTIC_HISTORY)
    }
  }
}
