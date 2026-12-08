// Manages 1 outbound WebSocket Long Connection per Feishu/Lark Custom App via @larksuiteoapi/node-sdk.
import * as Lark from '@larksuiteoapi/node-sdk'
import { larkEndpoints, type LarkRegion } from '../../shared/connector-bot-lark-contract'
import { larkConnectorOn } from './lark-switch'
import type { LarkStateStore } from './lark-state-store'
import {
  decodeBotChatEvent,
  decodeCardActionEvent,
  decodeInboundMessageEvent,
  type LarkBotChatEvent,
  type LarkCardActionEvent,
  type LarkCardActionResponse,
  type LarkInboundMessageEvent
} from './lark-ws-events'

const MAX_HISTORY_ENTRIES = 20
// Stay strictly inside Feishu/Lark's 3-second callback ACK budget.
const CARD_ACTION_ACK_BUDGET_MS = 2_500

export type LarkWsConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'failed'

export type LarkWsHistoryEntry = {
  at: number
  state: LarkWsConnectionState
  detail?: string
}

export type LarkWsAppConfig = {
  appId: string
  appSecret: string
  region: LarkRegion
  domainOverride?: string
}

export type LarkWsHandlers = {
  onMessage?: (event: LarkInboundMessageEvent) => void | Promise<void>
  onCardAction?: (
    event: LarkCardActionEvent
  ) => LarkCardActionResponse | void | Promise<LarkCardActionResponse | void>
  onBotChat?: (event: LarkBotChatEvent) => void | Promise<void>
  onStateChange?: (appId: string, state: LarkWsConnectionState, detail?: string) => void
}

export type LarkWsManagerOptions = {
  stateStore: LarkStateStore
  handlers: LarkWsHandlers
  isEnabled?: () => boolean
  now?: () => number
  cardActionTimeoutMs?: number
}

type ManagedApp = {
  config: LarkWsAppConfig
  client: Lark.WSClient
  state: LarkWsConnectionState
  history: LarkWsHistoryEntry[]
}

const SILENT_SDK_LOGGER = {
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
  trace: () => {}
}

export class LarkWsManager {
  private readonly stateStore: LarkStateStore
  private readonly handlers: LarkWsHandlers
  private readonly isEnabled: () => boolean
  private readonly now: () => number
  private readonly cardActionTimeoutMs: number
  private readonly apps = new Map<string, ManagedApp>()
  private readonly historyByApp = new Map<string, LarkWsHistoryEntry[]>()

  constructor(options: LarkWsManagerOptions) {
    this.stateStore = options.stateStore
    this.handlers = options.handlers
    this.isEnabled = options.isEnabled ?? larkConnectorOn
    this.now = options.now ?? Date.now
    this.cardActionTimeoutMs = options.cardActionTimeoutMs ?? CARD_ACTION_ACK_BUDGET_MS
  }

  async connectApp(config: LarkWsAppConfig): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    this.disconnectApp(config.appId)

    const history = this.historyByApp.get(config.appId) ?? []
    this.historyByApp.set(config.appId, history)

    const domain =
      config.domainOverride ?? (config.region === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu)

    const recordState = (next: LarkWsConnectionState, detail?: string): void => {
      const current = this.apps.get(config.appId)
      if (!current) {
        return
      }
      current.state = next
      history.push({ at: this.now(), state: next, ...(detail ? { detail } : {}) })
      if (history.length > MAX_HISTORY_ENTRIES) {
        history.shift()
      }
      this.handlers.onStateChange?.(config.appId, next, detail)
    }

    const client = new Lark.WSClient({
      appId: config.appId,
      appSecret: config.appSecret,
      domain,
      autoReconnect: true,
      loggerLevel: Lark.LoggerLevel.error,
      logger: SILENT_SDK_LOGGER,
      onReady: () => recordState('connected'),
      onReconnecting: () => recordState('reconnecting'),
      onReconnected: () => recordState('connected', 'reconnected'),
      onError: (err: Error) => recordState('failed', err.message)
    })

    const managed: ManagedApp = { config, client, state: 'connecting', history }
    this.apps.set(config.appId, managed)
    recordState('connecting', larkEndpoints(config.region).openApiBaseUrl)

    const eventDispatcher = new Lark.EventDispatcher({
      loggerLevel: Lark.LoggerLevel.error,
      logger: SILENT_SDK_LOGGER
    }).register({
      'im.message.receive_v1': (raw: unknown) => {
        const decoded = decodeInboundMessageEvent(config.appId, raw)
        if (!decoded) {
          return
        }
        // Official Feishu/Lark rule: deduplicate on message_id, NOT event_id.
        if (!this.stateStore.markMessageSeen(config.appId, decoded.messageId, this.now())) {
          return
        }
        // Detach work immediately so the WS frame ACKs well inside the 3-second budget.
        void Promise.resolve(this.handlers.onMessage?.(decoded)).catch((error: unknown) => {
          console.warn('[lark-ws] inbound message handler error', error)
        })
      },
      'card.action.trigger': async (raw: unknown) => {
        const decoded = decodeCardActionEvent(config.appId, raw)
        if (!decoded || !this.handlers.onCardAction) {
          return undefined
        }
        return this.runCardActionWithinBudget(decoded)
      },
      'im.chat.member.bot.added_v1': (raw: unknown) => {
        const decoded = decodeBotChatEvent(config.appId, 'added', raw)
        if (decoded) {
          void Promise.resolve(this.handlers.onBotChat?.(decoded)).catch(() => undefined)
        }
      },
      'im.chat.member.bot.deleted_v1': (raw: unknown) => {
        const decoded = decodeBotChatEvent(config.appId, 'deleted', raw)
        if (decoded) {
          void Promise.resolve(this.handlers.onBotChat?.(decoded)).catch(() => undefined)
        }
      }
    })

    await client.start({ eventDispatcher })
    return true
  }

  disconnectApp(appId: string): void {
    const existing = this.apps.get(appId)
    if (!existing) {
      return
    }
    this.apps.delete(appId)
    existing.state = 'disconnected'
    existing.history.push({ at: this.now(), state: 'disconnected' })
    if (existing.history.length > MAX_HISTORY_ENTRIES) {
      existing.history.shift()
    }
    try {
      existing.client.close({ force: true })
    } catch {
      // Best-effort close on torn-down socket.
    }
    this.handlers.onStateChange?.(appId, 'disconnected')
  }

  disconnectAll(): void {
    for (const appId of this.apps.keys()) {
      this.disconnectApp(appId)
    }
  }

  getConnectionState(appId: string): LarkWsConnectionState {
    return this.apps.get(appId)?.state ?? 'disconnected'
  }

  getConnectionHistory(appId: string): LarkWsHistoryEntry[] {
    return [...(this.historyByApp.get(appId) ?? [])]
  }

  connectedAppIds(): string[] {
    return [...this.apps.keys()]
  }

  private async runCardActionWithinBudget(
    event: LarkCardActionEvent
  ): Promise<LarkCardActionResponse | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const work = Promise.resolve(this.handlers.onCardAction?.(event)).catch(
        (error: unknown): undefined => {
          console.warn('[lark-ws] card action handler error', error)
          return undefined
        }
      )
      const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), this.cardActionTimeoutMs)
        timer.unref?.()
      })
      const result = await Promise.race([work, timeout])
      return result ?? undefined
    } finally {
      if (timer) {
        clearTimeout(timer)
      }
    }
  }
}
