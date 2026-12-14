// Host coordinator for WeCom AI bots: one long connection per BotID, on the host that owns the
// credential file. The SDK owns heartbeats and backoff, so this class never schedules a retry of
// its own and a network close can never become two competing backoffs.
import type {
  ConnectorWeComBotStatus,
  WeComFailureReason
} from '../../shared/connector-bot-wecom-contract'
import {
  defaultWeComCredentialStorePath,
  WeComCredentialStore,
  type WeComBotCredential
} from './wecom-credential-store'
import type { WeComHostServiceDeps } from './wecom-host-service-types'

export type { WeComHostServiceDeps } from './wecom-host-service-types'
import { weComConnectorOn } from './wecom-switch'
import type { WeComEventBody, WeComInboundBody } from './wecom-ws-types'
import { WeComWsClient, type WeComConnectionUpdate } from './wecom-ws-client'

type LiveBot = {
  credential: WeComBotCredential
  client: WeComWsClient
  connectionState: ConnectorWeComBotStatus['connectionState']
  failureReason?: WeComFailureReason
  lastInboundMessageAt?: number
}

export class WeComHostService {
  private readonly deps: WeComHostServiceDeps
  readonly credentialStore: WeComCredentialStore
  private readonly isEnabled: () => boolean
  private readonly now: () => number
  private readonly live = new Map<string, LiveBot>()
  private started = false
  private closed = false
  /** Frames from the platform, already deduplicated and admitted by the router in the app layer. */
  onInbound?: (wecomBotId: string, reqId: string, body: WeComInboundBody) => void
  onPlatformEvent?: (wecomBotId: string, reqId: string, body: WeComEventBody) => void

  constructor(deps: WeComHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? weComConnectorOn
    this.now = deps.now ?? Date.now
    this.credentialStore =
      deps.credentialStore ??
      new WeComCredentialStore(defaultWeComCredentialStorePath(deps.userDataPath))
  }

  async start(): Promise<void> {
    if (this.started || this.closed) {
      return
    }
    this.started = true
    if (this.isEnabled()) {
      await this.syncSavedBots()
    }
  }

  stop(): void {
    this.started = false
    this.closed = true
    for (const bot of this.live.values()) {
      bot.client.close()
    }
    this.live.clear()
  }

  /** Connects every saved bot that still belongs to a bot this host has. */
  async syncSavedBots(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    const credentials = await this.credentialStore.listBots()
    const botIds = new Set(this.deps.getBots().map((bot) => bot.id))
    for (const credential of credentials) {
      if (botIds.has(credential.botId)) {
        this.connectBot(credential)
      }
    }
  }

  /** Idempotent: a second call for the same BotID keeps the live connection instead of re-subscribing. */
  connectBot(credential: WeComBotCredential): void {
    if (this.closed || !this.isEnabled()) {
      return
    }
    const existing = this.live.get(credential.wecomBotId)
    if (existing && existing.client.connectionState !== 'failed') {
      if (existing.client.replacedByAnotherHost) {
        return
      }
      existing.credential = credential
      return
    }
    existing?.client.close()
    const client = new WeComWsClient({
      wecomBotId: credential.wecomBotId,
      secret: credential.secret,
      ...(this.deps.wsUrl ? { wsUrl: this.deps.wsUrl } : {}),
      ...(this.deps.reconnectBaseMs !== undefined
        ? { reconnectBaseMs: this.deps.reconnectBaseMs }
        : {}),
      ...(this.deps.heartbeatIntervalMs !== undefined
        ? { heartbeatIntervalMs: this.deps.heartbeatIntervalMs }
        : {}),
      onState: (update: WeComConnectionUpdate) =>
        this.recordState(credential.wecomBotId, client, update),
      onInbound: (frame) => {
        const node = this.live.get(credential.wecomBotId)
        if (!node || node.client !== client) {
          return
        }
        node.lastInboundMessageAt = this.now()
        this.onInbound?.(credential.wecomBotId, frame.reqId, frame.body)
      },
      onEvent: (frame) => {
        const node = this.live.get(credential.wecomBotId)
        if (!node || node.client !== client) {
          return
        }
        this.onPlatformEvent?.(credential.wecomBotId, frame.reqId, frame.body)
      }
    })
    this.live.set(credential.wecomBotId, {
      credential,
      client,
      connectionState: 'connecting'
    })
    client.connect()
  }

  /** Reconnects a bot the SDK gave up on, or one whose credential the owner just replaced. */
  async reconnectBot(wecomBotId: string): Promise<boolean> {
    const stored = await this.credentialStore.getBot(wecomBotId)
    if (!stored) {
      return false
    }
    const existing = this.live.get(wecomBotId)
    existing?.client.close()
    this.live.delete(wecomBotId)
    this.connectBot(stored)
    return true
  }

  async disconnectBot(
    wecomBotId: string,
    options: { deleteCredentials?: boolean } = {}
  ): Promise<void> {
    const existing = this.live.get(wecomBotId)
    this.live.delete(wecomBotId)
    existing?.client.close()
    if (options.deleteCredentials) {
      await this.credentialStore.deleteBot(wecomBotId)
    }
    this.deps.onStateChanged?.()
  }

  /** A deleted bot takes its connections and its saved Secrets with it. */
  async forgetBot(botId: string): Promise<string[]> {
    const active = [...this.live.values()]
      .filter((entry) => entry.credential.botId === botId)
      .map((entry) => entry.credential.wecomBotId)
    for (const wecomBotId of active) {
      this.live.get(wecomBotId)?.client.close()
      this.live.delete(wecomBotId)
    }
    let stored: string[] = []
    try {
      stored = await this.credentialStore.deleteBotsForBot(botId)
    } finally {
      this.deps.onStateChanged?.()
    }
    return [...new Set([...active, ...stored])]
  }

  getClient(wecomBotId: string): WeComWsClient | null {
    return this.live.get(wecomBotId)?.client ?? null
  }

  connectedBotIds(): string[] {
    return [...this.live.entries()]
      .filter(([, bot]) => bot.connectionState === 'connected')
      .map(([wecomBotId]) => wecomBotId)
  }

  async listBotStates(botId?: string): Promise<ConnectorWeComBotStatus[]> {
    const stored = botId
      ? await this.credentialStore.getBotsForBot(botId)
      : await this.credentialStore.listBots()
    return stored.map(
      ({ secret: _secret, updatedAt: _updatedAt, installationId: _id, ...meta }) => {
        const live = this.live.get(meta.wecomBotId)
        return {
          ...meta,
          connectionState: live?.connectionState ?? 'disconnected',
          ...(live?.failureReason ? { failureReason: live.failureReason } : {}),
          ...(live?.lastInboundMessageAt !== undefined
            ? { lastInboundMessageAt: live.lastInboundMessageAt }
            : {})
        }
      }
    )
  }

  async updateBotMetadata(
    wecomBotId: string,
    patch: { ownerWecomUserId?: string; ownerName?: string; botName?: string }
  ): Promise<WeComBotCredential | null> {
    const updated = await this.credentialStore.updateBot(wecomBotId, patch)
    const live = this.live.get(wecomBotId)
    if (updated && live) {
      live.credential = updated
    }
    if (updated) {
      this.deps.onStateChanged?.()
    }
    return updated
  }

  private recordState(
    wecomBotId: string,
    client: WeComWsClient,
    update: WeComConnectionUpdate
  ): void {
    const live = this.live.get(wecomBotId)
    // A replaced client's late frame must not paint the connection that took its place.
    if (!live || live.client !== client) {
      return
    }
    live.connectionState = update.state
    live.failureReason =
      update.state === 'failed' || update.state === 'taken_over' ? update.failureReason : undefined
    this.deps.onStateChanged?.()
  }
}
