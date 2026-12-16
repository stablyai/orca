// Host coordinator for WeCom AI bots: one long connection per BotID, on the host that owns the
// credential file. The SDK owns heartbeats and backoff, so this class never schedules a retry of
// its own and a network close can never become two competing backoffs.
import type {
  ConnectorWeComBotStatus,
  WeComFailureReason
} from '../../shared/connector-bot-wecom-contract'
import { WeComBridge } from './wecom-bridge'
import { WeComCallbackAdmission } from './wecom-callback-admission'
import { pairWeComOwner, type WeComOwnerPairingDeps } from './wecom-owner-pairing'
import {
  defaultWeComCredentialStorePath,
  WeComCredentialStore,
  type WeComBotCredential
} from './wecom-credential-store'
import type { WeComHostServiceDeps } from './wecom-host-service-types'

import { WeComRouter } from './wecom-router'
import { defaultWeComStateStorePath, WeComStateStore } from './wecom-state-store'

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
  private readonly stateStore: WeComStateStore
  private readonly router: WeComRouter
  private readonly bridge: WeComBridge
  private readonly callbacks: WeComCallbackAdmission
  private readonly ownerPairing: WeComOwnerPairingDeps
  private started = false
  private closed = false
  /** Frames from the platform, after dedupe and the router's admission: for tests and diagnostics. */
  onInbound?: (wecomBotId: string, reqId: string, body: WeComInboundBody) => void
  onPlatformEvent?: (wecomBotId: string, reqId: string, body: WeComEventBody) => void

  constructor(deps: WeComHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? weComConnectorOn
    this.now = deps.now ?? Date.now
    this.credentialStore =
      deps.credentialStore ??
      new WeComCredentialStore(defaultWeComCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new WeComStateStore(defaultWeComStateStorePath(deps.userDataPath))
    this.ownerPairing = {
      credentialStore: this.credentialStore,
      stateStore: this.stateStore,
      onCredentialUpdated: (wecomBotId, updated) => {
        const live = this.live.get(wecomBotId)
        if (live) {
          live.credential = updated
        }
      },
      onRepliesDropped: (wecomBotId) => this.bridge.clearBot(wecomBotId),
      ...(deps.onOwnerPaired ? { onOwnerPaired: deps.onOwnerPaired } : {}),
      ...(deps.onStateChanged ? { onStateChanged: deps.onStateChanged } : {})
    }
    this.callbacks = new WeComCallbackAdmission({
      stateStore: this.stateStore,
      ...(deps.now ? { now: deps.now } : {})
    })
    this.router = new WeComRouter({
      getCredential: (wecomBotId) => this.live.get(wecomBotId)?.credential ?? null,
      getBot: (botId) => this.deps.getBots().find((bot) => bot.id === botId) ?? null,
      onAuthorizedMessage: (routed) => this.bridge.dispatchInbound(routed),
      sendNotice: async (wecomBotId, reqId, text) => {
        const client = this.live.get(wecomBotId)?.client
        if (client) {
          await client.reply(reqId, { msgtype: 'markdown', markdown: { content: text } })
        }
      },
      onOwnerPaired: (credential, senderUserId) =>
        pairWeComOwner(this.ownerPairing, credential, senderUserId),
      ...(deps.now ? { now: deps.now } : {})
    })
    this.bridge = new WeComBridge({
      seam: () => deps.seam?.() ?? null,
      host: () => deps.host?.() ?? {},
      stateStore: this.stateStore,
      send: async (wecomBotId, reqId, body) => {
        const client = this.live.get(wecomBotId)?.client
        if (!client) {
          throw new Error('wecom_not_connected')
        }
        await client.reply(reqId, body)
      },
      listBotIds: () => [...this.live.keys()],
      replyJournal: () => deps.replyJournal?.() ?? null,
      ...(deps.placeholderWaitMs !== undefined
        ? { placeholderWaitMs: deps.placeholderWaitMs }
        : {}),
      ...(deps.now ? { now: deps.now } : {})
    })
  }

  async start(): Promise<void> {
    if (this.started || this.closed) {
      return
    }
    this.started = true
    if (!this.isEnabled()) {
      return
    }
    await this.stateStore.load()
    await this.syncSavedBots()
  }

  stop(): void {
    this.started = false
    this.closed = true
    for (const bot of this.live.values()) {
      bot.client.close()
    }
    this.live.clear()
    this.bridge.stop()
    this.stateStore.close()
  }

  /** Connects every saved bot that still belongs to a bot this host has. */
  async syncSavedBots(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    const botIds = new Set(this.deps.getBots().map((bot) => bot.id))
    const saved = await this.credentialStore.listBots()
    for (const credential of saved.filter((entry) => botIds.has(entry.botId))) {
      this.connectBot(credential)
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
      if (existing.credential.secret === credential.secret) {
        // The same binding saved again: keep the socket exactly as it is.
        existing.credential = credential
        return
      }
      // A rotated Secret only reaches WeCom through a new subscription, so the old socket goes first.
      existing.client.close()
      this.live.delete(credential.wecomBotId)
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
        this.acceptCallback(credential.wecomBotId, frame.reqId, frame.body)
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

  private acceptCallback(wecomBotId: string, reqId: string, body: WeComInboundBody): void {
    const msgid = body.msgid
    if (!msgid) {
      return
    }
    this.callbacks.accept({ wecomBotId, msgid }, () =>
      this.router.handleMessage({ wecomBotId, reqId, body }).catch((error: unknown) => {
        console.warn('[wecom] inbound routing failed; a re-push may try again', {
          wecomBotId,
          reason: error instanceof Error ? error.message : 'unknown'
        })
        throw error
      })
    )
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
    // Nothing owed to the old connection may be delivered after it: drop the bindings with it.
    this.stateStore.purgeBot(wecomBotId)
    this.router.clearBot(wecomBotId)
    this.bridge.clearBot(wecomBotId)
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
      this.stateStore.purgeBot(wecomBotId)
      this.router.clearBot(wecomBotId)
      this.bridge.clearBot(wecomBotId)
    }
    let stored: string[] = []
    try {
      stored = await this.credentialStore.deleteBotsForBot(botId)
    } finally {
      this.deps.onStateChanged?.()
    }
    return [...new Set([...active, ...stored])]
  }

  /** Called after the shared journal fills rows for this connector's bots. */
  repliesFilled(): void {
    if (this.isEnabled()) {
      void this.bridge.drainReplies()
    }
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
          // The only way to become the owner is this code, so it is minted whenever none is paired.
          ...(!meta.ownerWecomUserId
            ? { pairingCode: this.router.ensurePairingCode(meta.wecomBotId) }
            : {}),
          ...(live?.lastInboundMessageAt !== undefined
            ? { lastInboundMessageAt: live.lastInboundMessageAt }
            : {})
        }
      }
    )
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
    if (update.state === 'connected') {
      // Anything the platform owed this bot while the socket was away goes out now.
      void this.bridge.drainReplies(wecomBotId)
    }
    if (update.state === 'taken_over') {
      // Another host answers this BotID now: what this one still owed must never be sent here.
      this.stateStore.clearReplyBindings(wecomBotId)
      this.bridge.clearBot(wecomBotId)
    }
    this.deps.onStateChanged?.()
  }
}
