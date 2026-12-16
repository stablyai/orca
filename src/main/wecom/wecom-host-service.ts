// Host coordinator for WeCom AI bots: one long connection per BotID, on the host that owns the
// credential file. The SDK owns heartbeats and backoff, so this class never schedules a retry of
// its own and a network close can never become two competing backoffs.
import { changeConnection } from './wecom-connection-changes'
import type { ConnectorWeComBotStatus } from '../../shared/connector-bot-wecom-contract'
import { WeComScheduledDelivery } from './wecom-scheduled-delivery'
import { WeComFollowups } from './wecom-followups'
import type { WeComBridge } from './wecom-bridge'
import { WeComCallbackAdmission } from './wecom-callback-admission'
import { ownerPairing, pairWeComOwner, type WeComOwnerPairingDeps } from './wecom-owner-pairing'
import {
  defaultWeComCredentialStorePath,
  WeComCredentialStore,
  type WeComBotCredential
} from './wecom-credential-store'
import type { WeComHostServiceDeps } from './wecom-host-service-types'

import { createWeComBridge } from './wecom-host-bridge'
import { WeComRouter } from './wecom-router'
import { defaultWeComStateStorePath, WeComStateStore } from './wecom-state-store'

export type { WeComHostServiceDeps } from './wecom-host-service-types'
import { weComConnectorOn } from './wecom-switch'
import type { WeComEventBody, WeComInboundBody } from './wecom-ws-types'
import { WeComWsClient, type WeComConnectionUpdate } from './wecom-ws-client'

import { weComStatus, type LiveBot } from './wecom-status'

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
  private readonly scheduled: WeComScheduledDelivery
  private readonly followups: WeComFollowups
  private epoch = 0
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
    this.ownerPairing = ownerPairing(deps, this.credentialStore, this.stateStore, this.live, (id) =>
      this.bridge.clearBot(id)
    )
    this.callbacks = new WeComCallbackAdmission({
      stateStore: this.stateStore,
      ...(deps.now ? { now: deps.now } : {})
    })
    this.scheduled = new WeComScheduledDelivery(this.credentialStore, this.live, deps)
    this.followups = new WeComFollowups(
      deps.chats,
      (node, externalId) =>
        deps.seam?.()?.linkedChat({ source: 'wecom', externalId }, node.credential.botId)
          ?.sessionId,
      this.scheduled
    )
    this.router = new WeComRouter({
      getCredential: (wecomBotId) => this.live.get(wecomBotId)?.credential ?? null,
      getBot: (botId) => this.deps.getBots().find((bot) => bot.id === botId) ?? null,
      onAuthorizedMessage: async (routed) => {
        const node = this.live.get(routed.credential.wecomBotId)
        if (!node || (await this.scheduled.handle(routed))) {
          return
        }
        await this.bridge.dispatchInbound(routed)
        if (node === this.live.get(routed.credential.wecomBotId)) {
          this.followups.track(routed, node)
        }
      },
      sendNotice: async (wecomBotId, reqId, text) => {
        const client = this.live.get(wecomBotId)?.client
        if (!client) {
          throw new Error('wecom_not_connected')
        }
        await client.reply(reqId, { msgtype: 'markdown', markdown: { content: text } })
      },
      onOwnerPaired: (credential, senderUserId) =>
        changeConnection(async () => {
          if (this.live.get(credential.wecomBotId)?.credential !== credential) {
            throw new Error('wecom_binding_changed')
          }
          await pairWeComOwner(this.ownerPairing, credential, senderUserId)
        }),
      ...(deps.now ? { now: deps.now } : {})
    })
    this.bridge = createWeComBridge(deps, this.live, this.stateStore)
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
    this.scheduled.stop()
    this.followups.stop()
    this.bridge.stop()
    void this.stateStore.close()
  }

  /** Connects every saved bot that still belongs to a bot this host has. */
  async syncSavedBots(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    const botIds = new Set(this.deps.getBots().map((bot) => bot.id))
    const epoch = this.epoch
    const saved = await this.credentialStore.listBots()
    if (epoch !== this.epoch) {
      return
    }
    for (const credential of saved.filter((entry) => botIds.has(entry.botId))) {
      const { botId, wecomBotId, ownerWecomUserId, botName } = credential
      await this.deps.reconcileBinding?.({ botId, wecomBotId, ownerWecomUserId, botName })
      if (epoch !== this.epoch || this.closed) {
        return
      }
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
        if (
          existing.credential.installationId !== credential.installationId ||
          existing.credential.botId !== credential.botId ||
          existing.credential.ownerWecomUserId !== credential.ownerWecomUserId
        ) {
          existing.credential = credential
        }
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
      wsUrl: this.deps.wsUrl,
      reconnectBaseMs: this.deps.reconnectBaseMs,
      heartbeatIntervalMs: this.deps.heartbeatIntervalMs,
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
    const epoch = this.epoch
    const stored = await this.credentialStore.getBot(wecomBotId)
    if (!stored || epoch !== this.epoch || this.closed) {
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
    this.epoch++
    this.detach(wecomBotId)
    if (options.deleteCredentials) {
      await this.credentialStore.deleteBot(wecomBotId)
    }
    this.deps.onStateChanged?.()
  }

  private detach(wecomBotId: string): void {
    const existing = this.live.get(wecomBotId)
    this.live.delete(wecomBotId)
    existing?.client.close()
    // Nothing owed to the old connection may be delivered after it: drop the bindings with it.
    this.stateStore.purgeBot(wecomBotId)
    this.router.clearBot(wecomBotId)
    this.scheduled.clear(wecomBotId)
    this.followups.clear(wecomBotId)
    this.bridge.clearBot(wecomBotId)
  }

  /** A deleted bot takes its connections and its saved Secrets with it. */
  async forgetBot(botId: string): Promise<string[]> {
    this.epoch++
    const active = [...this.live.values()]
      .filter((entry) => entry.credential.botId === botId)
      .map((entry) => entry.credential.wecomBotId)
    for (const wecomBotId of active) {
      this.detach(wecomBotId)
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
    return weComStatus(stored, this.live, this.router)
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
      this.scheduled.wake(wecomBotId)
      void this.bridge.drainReplies(wecomBotId)
    }
    if (update.state === 'taken_over') {
      // Another host answers this BotID now: what this one still owed must never be sent here.
      this.stateStore.clearReplyBindings(wecomBotId)
      this.scheduled.clear(wecomBotId)
      this.followups.clear(wecomBotId)
      this.bridge.clearBot(wecomBotId)
    }
    this.deps.onStateChanged?.()
  }
}
