// One Stream connection per DingTalk robot: state + history, two-layer dedup, stale filter, failed-auth retry.
import type {
  DingTalkStreamFailureReason,
  DingTalkStreamState
} from '../../shared/connector-bot-dingtalk-contract'
import { dingtalkConnectorOn } from './dingtalk-switch'
import { decodeDingTalkMessage, type DingTalkInboundMessage } from './dingtalk-message-text'
import type { DingTalkStateStore } from './dingtalk-state-store'
import {
  DINGTALK_TOPIC_BOT_MESSAGE,
  DingTalkStreamClient,
  type DingTalkStreamClientOptions
} from './dingtalk-stream-client'

const MAX_HISTORY_ENTRIES = 20
const MAX_FRAME_IDS = 2_000
// Re-deliveries after a reconnect storm or a long outage must not start old work.
export const DINGTALK_STALE_MESSAGE_MS = 30 * 60 * 1_000
// A refused connection is retried in the background; the card stays failed until one succeeds.
const FAILED_RESTART_DELAY_MS = 120_000

export type DingTalkStreamHistoryEntry = { at: number; state: DingTalkStreamState; detail?: string }

export type DingTalkStreamAppConfig = {
  clientId: string
  clientSecret: string
  robotName?: string
  baseUrl?: string
}

export type DingTalkStreamManagerOptions = {
  stateStore: DingTalkStateStore
  onMessage: (message: DingTalkInboundMessage) => void | Promise<void>
  onStateChange?: (clientId: string, state: DingTalkStreamState) => void
  isEnabled?: () => boolean
  now?: () => number
  failedRestartDelayMs?: number
  clientOptions?: Partial<DingTalkStreamClientOptions>
}

type ManagedApp = {
  config: DingTalkStreamAppConfig
  client: DingTalkStreamClient
  state: DingTalkStreamState
  failureReason?: DingTalkStreamFailureReason
  frameIds: Set<string>
}

export class DingTalkStreamManager {
  private readonly opts: DingTalkStreamManagerOptions
  private readonly now: () => number
  private readonly apps = new Map<string, ManagedApp>()
  private readonly history = new Map<string, DingTalkStreamHistoryEntry[]>()
  private readonly restartTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(opts: DingTalkStreamManagerOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  connectApp(config: DingTalkStreamAppConfig): boolean {
    return this.start(config)
  }

  private start(
    config: DingTalkStreamAppConfig,
    preserveFailed?: DingTalkStreamFailureReason
  ): boolean {
    if (!(this.opts.isEnabled ?? dingtalkConnectorOn)()) {
      return false
    }
    if (preserveFailed) {
      const prev = this.apps.get(config.clientId)
      this.clearRestart(config.clientId)
      prev?.client.close()
    } else {
      this.disconnectApp(config.clientId)
    }
    const history = this.history.get(config.clientId) ?? []
    this.history.set(config.clientId, history)
    const record = (
      next: DingTalkStreamState,
      detail?: string,
      reason?: DingTalkStreamFailureReason
    ): void => {
      const current = this.apps.get(config.clientId)
      // A replaced client's late callback must not write over the new connection's state.
      if (!current || current.client !== client) {
        return
      }
      current.state = next
      current.failureReason = next === 'failed' ? reason : undefined
      history.push({ at: this.now(), state: next, ...(detail ? { detail } : {}) })
      if (history.length > MAX_HISTORY_ENTRIES) {
        history.shift()
      }
      this.opts.onStateChange?.(config.clientId, next)
    }
    const client = new DingTalkStreamClient({
      ...this.opts.clientOptions,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
      onReady: () => record('connected'),
      onReconnecting: () => {
        if (this.apps.get(config.clientId)?.state !== 'failed') {
          record('reconnecting')
        }
      },
      onError: (error, info) => {
        const reason: DingTalkStreamFailureReason = info.authRejected ? 'auth_error' : 'other'
        record('failed', error.message, reason)
        this.scheduleRestart(config, client, reason)
      },
      onCallback: (frame) => {
        if (frame.headers.topic === DINGTALK_TOPIC_BOT_MESSAGE) {
          this.receive(config, frame.headers.messageId, frame.data)
        }
      }
    })
    const managed: ManagedApp = {
      config,
      client,
      state: preserveFailed ? 'failed' : 'connecting',
      ...(preserveFailed ? { failureReason: preserveFailed } : {}),
      frameIds: this.apps.get(config.clientId)?.frameIds ?? new Set()
    }
    this.apps.set(config.clientId, managed)
    if (!preserveFailed) {
      record('connecting')
    }
    client.start()
    return true
  }

  private receive(config: DingTalkStreamAppConfig, frameId: string, data: string): void {
    const app = this.apps.get(config.clientId)
    if (!app) {
      return
    }
    // Layer 1: the same delivery seen twice on this connection.
    if (app.frameIds.has(frameId)) {
      return
    }
    app.frameIds.add(frameId)
    const oldest = app.frameIds.values().next()
    if (app.frameIds.size > MAX_FRAME_IDS && !oldest.done) {
      app.frameIds.delete(oldest.value)
    }
    const message = decodeDingTalkMessage(config.clientId, data, config.robotName)
    if (!message) {
      return
    }
    const now = this.now()
    if (message.createAt !== undefined && now - message.createAt > DINGTALK_STALE_MESSAGE_MS) {
      return
    }
    // Layer 2: a re-delivery carries a new frame id but the same msgId, also across restarts.
    if (!this.opts.stateStore.markMessageSeen(config.clientId, message.msgId, now)) {
      return
    }
    void Promise.resolve()
      .then(() => this.opts.onMessage(message))
      .catch((error: unknown) => {
        console.warn(
          '[dingtalk-stream] inbound handler failed',
          error instanceof Error ? error.name : ''
        )
      })
  }

  disconnectApp(clientId: string): void {
    this.clearRestart(clientId)
    const existing = this.apps.get(clientId)
    if (!existing) {
      return
    }
    this.apps.delete(clientId)
    existing.client.close()
    const history = this.history.get(clientId)
    history?.push({ at: this.now(), state: 'disconnected' })
    if (history && history.length > MAX_HISTORY_ENTRIES) {
      history.shift()
    }
    this.opts.onStateChange?.(clientId, 'disconnected')
  }

  disconnectAll(): void {
    for (const clientId of this.apps.keys()) {
      this.disconnectApp(clientId)
    }
  }

  getConnectionState(clientId: string): DingTalkStreamState {
    return this.apps.get(clientId)?.state ?? 'disconnected'
  }

  getFailureReason(clientId: string): DingTalkStreamFailureReason | undefined {
    const app = this.apps.get(clientId)
    return app?.state === 'failed' ? app.failureReason : undefined
  }

  getConnectionHistory(clientId: string): DingTalkStreamHistoryEntry[] {
    return [...(this.history.get(clientId) ?? [])]
  }

  private clearRestart(clientId: string): void {
    clearTimeout(this.restartTimers.get(clientId))
    this.restartTimers.delete(clientId)
  }

  private scheduleRestart(
    config: DingTalkStreamAppConfig,
    client: DingTalkStreamClient,
    reason: DingTalkStreamFailureReason
  ): void {
    this.clearRestart(config.clientId)
    const timer = setTimeout(() => {
      this.restartTimers.delete(config.clientId)
      if (this.apps.get(config.clientId)?.client === client) {
        this.start(config, reason)
      }
    }, this.opts.failedRestartDelayMs ?? FAILED_RESTART_DELAY_MS)
    timer.unref?.()
    this.restartTimers.set(config.clientId, timer)
  }
}
