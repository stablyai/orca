// One long poll per Weixin account: persisted cursor, dedupe-friendly batches, backoff and cancel.
import type { WeixinPollState } from '../../shared/connector-bot-weixin-contract'
import { WeixinApiError, type WeixinMessage } from './weixin-api-types'
import { WeixinProtocolClient, type WeixinProtocolClientOptions } from './weixin-protocol-client'
import type { WeixinStateStore } from './weixin-state-store'

/** The protocol pauses an account for an hour after ret -14. */
export const WEIXIN_SESSION_PAUSE_MS = 60 * 60 * 1000
/** A pause is re-checked at this cadence, so it ends on time without waking earlier. */
export const WEIXIN_PAUSE_RECHECK_MS = 1_000
const MAX_DIAGNOSTIC_HISTORY = 20

export type WeixinStateTransition = {
  at: string
  from: WeixinPollState
  to: WeixinPollState
  reason?: string
}

export type WeixinSanitizedApiError = {
  at: string
  method: string
  httpStatus: number
  kind: WeixinApiError['kind']
  ret?: number
}

export type WeixinPollerTarget = {
  ilinkBotId: string
  botId: string
  botToken: string
  baseUrl: string
}

export type WeixinPollerDiagnostics = {
  pollState: WeixinPollState
  lastError?: string
  transitions: WeixinStateTransition[]
  apiErrors: WeixinSanitizedApiError[]
}

type ActivePoller = {
  target: WeixinPollerTarget
  client: WeixinProtocolClient
  controller: AbortController
  state: WeixinPollState
  running: boolean
  lastError?: string
  transitions: WeixinStateTransition[]
  apiErrors: WeixinSanitizedApiError[]
  promise: Promise<void>
}

export type WeixinPollerManagerOptions = {
  stateStore: WeixinStateStore
  /** Whole batches, so a failed batch is polled again from the same cursor. */
  onMessages: (target: WeixinPollerTarget, messages: readonly WeixinMessage[]) => Promise<void>
  onStateChange?: (ilinkBotId: string, state: WeixinPollState, lastError?: string) => void
  clientOptions?: WeixinProtocolClientOptions
  baseBackoffMs?: number
  maxBackoffMs?: number
  now?: () => number
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export class WeixinPollerManager {
  private readonly pollers = new Map<string, ActivePoller>()
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number

  constructor(private readonly options: WeixinPollerManagerOptions) {
    this.baseBackoffMs = options.baseBackoffMs ?? 1_000
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  startAccount(target: WeixinPollerTarget): boolean {
    const existing = this.pollers.get(target.ilinkBotId)
    if (existing && existing.running && !existing.controller.signal.aborted) {
      if (
        existing.target.botToken === target.botToken &&
        existing.target.baseUrl === target.baseUrl
      ) {
        return true
      }
      existing.controller.abort()
    }
    // A replaced poller may still be inside its handler; the new loop starts after it settles.
    const previous = existing?.promise.catch(() => undefined) ?? Promise.resolve()
    const controller = new AbortController()
    const client = new WeixinProtocolClient({
      ...this.options.clientOptions,
      baseUrl: target.baseUrl,
      token: target.botToken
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
    this.pollers.set(target.ilinkBotId, entry)
    this.recordTransition(entry, 'disconnected', 'connecting', 'start')
    entry.promise = previous.then(() => this.runLoop(entry))
    return true
  }

  async stopAccount(ilinkBotId: string): Promise<void> {
    const entry = this.pollers.get(ilinkBotId)
    if (!entry) {
      return
    }
    entry.controller.abort()
    await entry.promise.catch(() => undefined)
    if (this.pollers.get(ilinkBotId) === entry) {
      this.transition(entry, 'disconnected', 'stopped')
      this.pollers.delete(ilinkBotId)
    }
    await this.options.stateStore.flush().catch(() => undefined)
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.pollers.keys()].map((id) => this.stopAccount(id)))
  }

  getState(ilinkBotId: string): WeixinPollState {
    return this.pollers.get(ilinkBotId)?.state ?? 'disconnected'
  }

  getDiagnostics(ilinkBotId: string): WeixinPollerDiagnostics {
    const entry = this.pollers.get(ilinkBotId)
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

  recordApiError(ilinkBotId: string, error: WeixinApiError): void {
    const entry = this.pollers.get(ilinkBotId)
    if (!entry) {
      return
    }
    entry.apiErrors.push({
      at: new Date(this.now()).toISOString(),
      method: error.method,
      httpStatus: error.httpStatus,
      kind: error.kind,
      ...(error.ret !== undefined ? { ret: error.ret } : {})
    })
    if (entry.apiErrors.length > MAX_DIAGNOSTIC_HISTORY) {
      entry.apiErrors.splice(0, entry.apiErrors.length - MAX_DIAGNOSTIC_HISTORY)
    }
  }

  private async runLoop(entry: ActivePoller): Promise<void> {
    const { ilinkBotId } = entry.target
    let attempt = 0
    let consecutiveFailures = 0
    let hasConnected = false
    try {
      while (!entry.controller.signal.aborted) {
        const pausedUntil = this.options.stateStore.getSessionPausedUntil(ilinkBotId)
        if (pausedUntil && pausedUntil > this.now()) {
          this.transition(entry, 'session_paused', 'ret_minus_14')
          const remaining = Math.min(pausedUntil - this.now(), WEIXIN_SESSION_PAUSE_MS)
          await abortableDelay(
            Math.min(remaining, WEIXIN_PAUSE_RECHECK_MS),
            entry.controller.signal
          )
          continue
        }
        if (pausedUntil) {
          await this.options.stateStore.clearSessionPause(ilinkBotId)
        }
        try {
          // The saved cursor is unknown until the state file is read.
          await this.options.stateStore.load()
          const cursor = this.options.stateStore.getCursor(ilinkBotId)
          const result = await entry.client.getUpdates({ cursor, signal: entry.controller.signal })
          attempt = 0
          consecutiveFailures = 0
          if (entry.state !== 'connected') {
            entry.lastError = undefined
            this.transition(entry, 'connected', 'poll_ok')
          }
          hasConnected = true
          if (entry.controller.signal.aborted) {
            return
          }
          if (result.messages.length > 0) {
            await this.options.onMessages(entry.target, result.messages)
          }
          // Saved only after the batch was taken, so a crash replays it and claims skip repeats.
          await this.options.stateStore.setCursor(ilinkBotId, result.cursor)
          await this.options.stateStore.flush().catch(() => undefined)
        } catch (error) {
          if (entry.controller.signal.aborted) {
            return
          }
          if (error instanceof WeixinApiError) {
            this.recordApiError(ilinkBotId, error)
            if (error.kind === 'session_paused') {
              await this.options.stateStore.markSessionPaused(
                ilinkBotId,
                this.now() + WEIXIN_SESSION_PAUSE_MS
              )
              entry.lastError = 'Weixin paused this account for an hour.'
              this.transition(entry, 'session_paused', 'ret_minus_14')
              continue
            }
            if (error.kind === 'unauthorized') {
              entry.lastError = 'Weixin rejected this account token.'
              this.transition(entry, 'auth_error', 'http_401')
              return
            }
            if (error.kind === 'url_rejected') {
              entry.lastError = 'Refused a Weixin API address that is not an official host.'
              this.transition(entry, 'failed', 'url_rejected')
              return
            }
            entry.lastError = error.message
          } else {
            entry.lastError = error instanceof Error ? error.message : String(error)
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

  private transition(entry: ActivePoller, next: WeixinPollState, reason?: string): void {
    const prev = entry.state
    if (prev === next) {
      return
    }
    entry.state = next
    this.recordTransition(entry, prev, next, reason)
    this.options.onStateChange?.(entry.target.ilinkBotId, next, entry.lastError)
  }

  private recordTransition(
    entry: ActivePoller,
    from: WeixinPollState,
    to: WeixinPollState,
    reason?: string
  ): void {
    entry.transitions.push({
      at: new Date(this.now()).toISOString(),
      from,
      to,
      ...(reason ? { reason } : {})
    })
    if (entry.transitions.length > MAX_DIAGNOSTIC_HISTORY) {
      entry.transitions.splice(0, entry.transitions.length - MAX_DIAGNOSTIC_HISTORY)
    }
  }
}
