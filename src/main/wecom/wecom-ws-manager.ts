// Manages one outbound WeCom long connection per WeCom bot, with its state and history.
import {
  WECOM_DEFAULT_WS_URL,
  WECOM_LIMITS,
  type WeComInboundMessage,
  type WeComWsState,
  type WeComWsFailureReason
} from '#shared/connector-bot-wecom-contract'
import { wecomConnectorOn } from './wecom-switch'
import { WeComWsClient, type WeComWsClientOptions, type WeComWsStop } from './wecom-ws-client'

const MAX_HISTORY_ENTRIES = 20

export type WeComWsHistoryEntry = {
  at: number
  state: WeComWsState
  detail?: string
}

/** `connected` once WeCom accepted the subscribe; any other kind is final until a manual retry. */
export type WeComConnectOutcome =
  | { kind: 'connected' }
  | { kind: WeComWsFailureReason; detail?: string }

export type WeComWsManagerOptions = {
  onMessage: (wecomBotId: string, message: WeComInboundMessage) => void
  onStateChange?: (wecomBotId: string, state: WeComWsState, detail?: string) => void
  /** The socket address; a test points it at its fake server. */
  url?: string
  isEnabled?: () => boolean
  now?: () => number
  limits?: WeComWsClientOptions['limits']
  failedRestartDelayMs?: number
}

type ManagedBot = {
  client: WeComWsClient
  state: WeComWsState
  failureReason?: WeComWsFailureReason
  history: WeComWsHistoryEntry[]
}

function toOutcome(stop: WeComWsStop): WeComConnectOutcome {
  switch (stop.reason) {
    case 'auth_error':
      return {
        kind: 'auth_error',
        detail: `errcode ${stop.errcode}: ${stop.errmsg || 'refused'}`
      }
    case 'replaced':
      return { kind: 'replaced', detail: 'connected_elsewhere' }
    case 'unreachable':
      return { kind: 'unreachable', detail: stop.detail }
  }
}

export class WeComWsManager {
  private readonly isEnabled: () => boolean
  private readonly now: () => number
  private readonly failedRestartDelayMs: number
  private readonly bots = new Map<string, ManagedBot>()
  /** Each bot's Secret, kept in memory so a restart after a network failure can subscribe again. */
  private readonly secrets = new Map<string, string>()
  private readonly restartTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly opts: WeComWsManagerOptions) {
    this.isEnabled = opts.isEnabled ?? wecomConnectorOn
    this.now = opts.now ?? Date.now
    this.failedRestartDelayMs = opts.failedRestartDelayMs ?? WECOM_LIMITS.failedRestartMs
  }

  /** Waits for WeCom's answer to the subscribe. */
  async connectBot(credential: {
    wecomBotId: string
    secret: string
  }): Promise<WeComConnectOutcome> {
    if (!this.isEnabled()) {
      return { kind: 'unreachable', detail: 'wecom_off' }
    }
    this.disconnect(credential.wecomBotId)
    const { wecomBotId } = credential
    this.secrets.set(wecomBotId, credential.secret)
    const history: WeComWsHistoryEntry[] = []
    let resolveFirst: (outcome: WeComConnectOutcome) => void = () => undefined
    const first = new Promise<WeComConnectOutcome>((resolve) => {
      resolveFirst = resolve
    })
    let answered = false
    const answer = (outcome: WeComConnectOutcome): void => {
      if (!answered) {
        answered = true
        resolveFirst(outcome)
      }
    }
    const client = new WeComWsClient({
      wecomBotId,
      secret: credential.secret,
      url: this.opts.url ?? WECOM_DEFAULT_WS_URL,
      limits: this.opts.limits,
      onMessage: (message) => this.opts.onMessage(wecomBotId, message),
      onState: (state, detail) => {
        // A replaced client's late callback must not write to the new connection's state.
        if (this.bots.get(wecomBotId)?.client !== client) {
          return
        }
        this.record(wecomBotId, state, detail)
        if (state === 'connected') {
          answer({ kind: 'connected' })
        }
      },
      onStopped: (stop) => this.stopped(wecomBotId, client, stop, answer)
    })
    this.bots.set(wecomBotId, { client, state: 'connecting', history })
    this.record(wecomBotId, 'connecting')
    await client.start()
    // `start` also returns when the socket closed during the subscribe without a frame.
    if (!answered) {
      answer(
        client.isConnected
          ? { kind: 'connected' }
          : { kind: 'unreachable', detail: 'subscribe_interrupted' }
      )
    }
    return first
  }

  private stopped(
    wecomBotId: string,
    client: WeComWsClient,
    stop: WeComWsStop,
    answer: (outcome: WeComConnectOutcome) => void
  ): void {
    if (this.bots.get(wecomBotId)?.client !== client) {
      return
    }
    const outcome = toOutcome(stop)
    const detail = outcome.kind === 'connected' ? undefined : outcome.detail
    this.record(
      wecomBotId,
      'failed',
      detail,
      outcome.kind === 'connected' ? undefined : outcome.kind
    )
    answer(outcome)
    if (outcome.kind !== 'unreachable') {
      return
    }
    // A network that comes back later needs nobody to press Retry.
    const timer = setTimeout(() => {
      this.restartTimers.delete(wecomBotId)
      if (this.bots.get(wecomBotId)?.client === client && this.isEnabled()) {
        void this.connectBot({ wecomBotId, secret: this.secrets.get(wecomBotId) ?? '' })
      }
    }, this.failedRestartDelayMs)
    timer.unref?.()
    this.restartTimers.set(wecomBotId, timer)
  }

  private record(
    wecomBotId: string,
    state: WeComWsState,
    detail?: string,
    failureReason?: WeComWsFailureReason
  ): void {
    const managed = this.bots.get(wecomBotId)
    if (!managed) {
      return
    }
    managed.state = state
    managed.failureReason = state === 'failed' ? failureReason : undefined
    managed.history.push({ at: this.now(), state, ...(detail ? { detail } : {}) })
    if (managed.history.length > MAX_HISTORY_ENTRIES) {
      managed.history.shift()
    }
    this.opts.onStateChange?.(wecomBotId, state, detail)
  }

  disconnect(wecomBotId: string): void {
    clearTimeout(this.restartTimers.get(wecomBotId))
    this.restartTimers.delete(wecomBotId)
    this.secrets.delete(wecomBotId)
    const existing = this.bots.get(wecomBotId)
    if (!existing) {
      return
    }
    this.bots.delete(wecomBotId)
    existing.client.close()
    this.opts.onStateChange?.(wecomBotId, 'disconnected')
  }

  disconnectAll(): void {
    for (const wecomBotId of this.bots.keys()) {
      this.disconnect(wecomBotId)
    }
  }

  connectedBotIds(): string[] {
    return [...this.bots.entries()]
      .filter(([, bot]) => bot.client.isConnected)
      .map(([wecomBotId]) => wecomBotId)
  }

  getClient(wecomBotId: string): WeComWsClient | null {
    return this.bots.get(wecomBotId)?.client ?? null
  }

  getState(wecomBotId: string): WeComWsState {
    return this.bots.get(wecomBotId)?.state ?? 'disconnected'
  }

  getFailureReason(wecomBotId: string): WeComWsFailureReason | undefined {
    const managed = this.bots.get(wecomBotId)
    return managed?.state === 'failed' ? managed.failureReason : undefined
  }

  getHistory(wecomBotId: string): WeComWsHistoryEntry[] {
    return [...(this.bots.get(wecomBotId)?.history ?? [])]
  }
}
