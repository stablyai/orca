// Host lifecycle coordinator for WeChat iLink bots: runs on Desktop and paired orca serve / orcad.
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WechatApiClient } from './wechat-api-client'
import type {
  WechatSendFileOptions,
  WechatSendImageOptions,
  WechatSendResult,
  WechatSendVoiceOptions
} from './wechat-api-client'
import { WechatHostSender } from './wechat-host-sender'
import {
  defaultWechatCredentialStorePath,
  WechatCredentialStore,
  type WechatBotCredential
} from './wechat-credential-store'
import { WechatBridge } from './wechat-bridge'
import { WechatRouter, type WechatInboundOutcome } from './wechat-router'
import { WechatPoller, type WechatInboundMessage } from './wechat-poller'
import { defaultWechatStatePath, WechatStateStore } from './wechat-state-store'
import { wechatConnectorOn } from './wechat-switch'
import type { WechatBotRuntimeState, WechatHostServiceDeps } from './wechat-host-types'

export type { WechatBotRuntimeState, WechatHostServiceDeps } from './wechat-host-types'

const CONNECT_RETRY_BASE_MS = 1_000
const CONNECT_RETRY_MAX_MS = 60_000

export class WechatHostService {
  readonly credentialStore: WechatCredentialStore
  readonly stateStore: WechatStateStore
  readonly router: WechatRouter
  readonly bridge: WechatBridge
  private readonly deps: WechatHostServiceDeps
  private readonly isEnabled: () => boolean
  private readonly botsCache = new Map<string, WechatBotCredential>()
  private readonly clients = new Map<string, WechatApiClient>()
  private readonly pollers = new Map<string, WechatPoller>()
  private readonly sender: WechatHostSender
  private readonly connectRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly connectAttempts = new Map<string, number>()
  private readonly lastErrors = new Map<string, string>()
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(deps: WechatHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? wechatConnectorOn
    this.credentialStore =
      deps.credentialStore ??
      new WechatCredentialStore(defaultWechatCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new WechatStateStore(defaultWechatStatePath(deps.userDataPath))
    this.bridge = new WechatBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (id) => this.clients.get(id) ?? null,
      listConnectedBotIds: () => [...this.clients.keys()],
      getRouter: () => this.router,
      replyJournal:
        deps.replyJournal ??
        (() => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null),
      now: deps.now,
      outboxRetryBaseMs: deps.outboxRetryBaseMs,
      automations: deps.automations,
      runForEvent: deps.runForEvent
    })
    this.router = new WechatRouter({
      getBot: (botId) => deps.getBots().find((b) => b.id === botId) ?? null,
      onAuthorizedMessage: (routed) => this.bridge.dispatchInbound(routed),
      onUnauthorizedSender: () => {
        // v1: no notice to strangers; the owner can add them as members later.
      }
    })
    this.sender = new WechatHostSender({
      getClient: (id) => this.clients.get(id) ?? null,
      peerUserIdOf: (id) => this.peerUserIdOf(id),
      contextTokenOf: (id, peer) => this.stateStore.contextToken(id, peer)
    })
  }

  async start(): Promise<void> {
    if (this.started) {
      return
    }
    this.started = true
    if (this.isEnabled()) {
      await this.syncSavedBots()
    }
  }

  stop(): void {
    this.started = false
    this.pauseAll()
    // A connector switch-off must also revoke the bridge's deferred automation retries, or a
    // still-enabled rule could admit new work under a stopped bridge.
    this.bridge.cancelAllRetries()
    if (!this.closed) {
      this.closed = true
      this.stateStore.close()
      // Drain before any replacement store loads on the same path.
      void this.stateStore.drained().catch(() => undefined)
    }
  }

  repliesFilled(): void {
    if (this.isEnabled()) {
      void this.bridge.drainReplies()
    }
  }

  async syncSavedBots(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    if (!this.stateLoaded) {
      this.stateLoaded = true
      await this.stateStore.load()
    }
    const bots = await this.credentialStore.listBots()
    const records = this.deps.getBots()
    for (const bot of bots) {
      const record = records.find((b) => b.id === bot.botId)
      if (!record) {
        continue
      }
      // Revoked at recovery: the bot record no longer lists this account, so its credential is
      // orphaned; drop it instead of reconnecting an account the owner unlinked.
      if (!(record.wechatBots ?? []).some((wx) => wx.wechatBotId === bot.wechatBotId)) {
        await this.credentialStore.deleteBot(bot.wechatBotId)
        this.stateStore.purgeBot(bot.wechatBotId)
        continue
      }
      await this.connectBotWithRetry(bot)
    }
  }

  async connectBotWithRetry(credential: WechatBotCredential): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    try {
      return await this.connectBot(credential)
    } catch (error: unknown) {
      console.warn('[wechat] failed to connect bot; scheduling retry', {
        wechatBotId: credential.wechatBotId,
        error
      })
      this.scheduleConnectRetry(credential)
      return false
    }
  }

  async connectBot(credential: WechatBotCredential): Promise<boolean> {
    if (this.closed || !this.isEnabled()) {
      return false
    }
    // Revalidate the saved binding: a concurrent Disconnect can revoke the link between the
    // retry's snapshot read and this reconnect, and a revoked account must not come back live.
    const record = this.deps.getBots().find((b) => b.id === credential.botId)
    if (!(record?.wechatBots ?? []).some((wx) => wx.wechatBotId === credential.wechatBotId)) {
      return false
    }
    this.clearRetryTimer(credential.wechatBotId)
    // A re-setup with the same account id replaces the poller; stop the old loop first so it
    // does not keep running behind the replacement.
    this.pollers.get(credential.wechatBotId)?.stop()
    // An in-flight drain holds the captured predecessor client; bumping the generation stops it
    // from sending further rows through a client the re-setup just replaced.
    this.bridge.clearBot(credential.wechatBotId)
    this.botsCache.set(credential.wechatBotId, credential)
    const client = new WechatApiClient({ token: credential.token, baseUrl: credential.baseUrl })
    this.clients.set(credential.wechatBotId, client)
    this.bridge.startWatching()
    const poller = new WechatPoller({
      wechatBotId: credential.wechatBotId,
      client,
      stateStore: this.stateStore,
      onInbound: (message) => this.handleInbound(message),
      onStateChanged: (_state, error) => {
        // A recovered poller clears the stale error: listBotStates must not keep reporting a
        // pause that has ended.
        const errors = this.lastErrors
        const id = credential.wechatBotId
        void (error ? errors.set(id, error) : errors.delete(id))
        this.deps.onStateChanged?.()
      }
    })
    this.pollers.set(credential.wechatBotId, poller)
    poller.start()
    void this.bridge.drainReplies(credential.wechatBotId)
    return true
  }

  async disconnectBot(
    wechatBotId: string,
    options: { deleteCredentials?: boolean } = {}
  ): Promise<void> {
    this.teardownBotMemory(wechatBotId)
    if (options.deleteCredentials) {
      await this.credentialStore.deleteBot(wechatBotId)
      this.stateStore.purgeBot(wechatBotId)
      // The purge must reach disk before the caller believes the account is gone.
      await this.stateStore.drained()
    }
    // A connect retry that fired during the credential delete recreated its client; tearing
    // down again means Disconnect never returns with a live client for a removed account.
    this.teardownBotMemory(wechatBotId)
    this.deps.onStateChanged?.()
  }

  async forgetBot(botId: string): Promise<string[]> {
    const activeIds = [...this.botsCache.values()].flatMap((entry) =>
      entry.botId === botId ? [entry.wechatBotId] : []
    )
    activeIds.forEach((id) => this.teardownBotMemory(id))
    let storedIds: string[] = []
    try {
      storedIds = await this.credentialStore.deleteBotsForBot(botId)
    } finally {
      for (const id of new Set([...activeIds, ...storedIds])) {
        this.teardownBotMemory(id)
        this.stateStore.purgeBot(id)
      }
      this.deps.onStateChanged?.()
    }
    return [...new Set([...activeIds, ...storedIds])]
  }

  /** The bot states the settings surface shows: saved metadata plus the live poll state. */
  async listBotStates(botId?: string): Promise<WechatBotRuntimeState[]> {
    const stored = botId
      ? await this.credentialStore.getBotsForBot(botId)
      : await this.credentialStore.listBots()
    return stored.map(({ token: _t, baseUrl: _b, updatedAt: _u, installationId: _i, ...meta }) => {
      const poller = this.pollers.get(meta.wechatBotId)
      return {
        ...meta,
        pollState: poller?.pollState ?? 'disconnected',
        ...(this.lastErrors.get(meta.wechatBotId)
          ? { lastError: this.lastErrors.get(meta.wechatBotId) }
          : {})
      }
    })
  }

  /** Send through the connected client for this wechat bot, using the stored context token. */
  sendTextMessage(
    wechatBotId: string,
    toUserId: string,
    text: string,
    contextToken?: string
  ): Promise<WechatSendResult> {
    return this.sender.sendText(wechatBotId, toUserId, text, contextToken)
  }

  /** An administrative text send to the configured owner, resolved from the live binding so the
   *  recipient and the client come from one coherent view. */
  sendOwnerTextMessage(
    wechatBotId: string,
    text: string,
    contextToken?: string
  ): Promise<WechatSendResult> {
    return this.sender.sendText(wechatBotId, this.peerUserIdOf(wechatBotId), text, contextToken)
  }

  sendImageMessage(
    wechatBotId: string,
    options: Omit<WechatSendImageOptions, 'toUserId'>
  ): Promise<WechatSendResult> {
    return this.sender.sendImage(wechatBotId, options)
  }

  sendVoiceMessage(
    wechatBotId: string,
    options: Omit<WechatSendVoiceOptions, 'toUserId'>
  ): Promise<WechatSendResult> {
    return this.sender.sendVoice(wechatBotId, options)
  }

  sendFileMessage(
    wechatBotId: string,
    options: Omit<WechatSendFileOptions, 'toUserId'>
  ): Promise<WechatSendResult> {
    return this.sender.sendFile(wechatBotId, options)
  }

  private peerUserIdOf(wechatBotId: string): string {
    const stored = this.botsCache.get(wechatBotId)
    if (!stored) {
      throw new Error(`wechat bot unknown: ${wechatBotId}`)
    }
    return stored.ownerUserId
  }

  private async handleInbound(message: WechatInboundMessage): Promise<WechatInboundOutcome> {
    const credential = this.botsCache.get(message.wechatBotId)
    if (!credential) {
      return 'ignored'
    }
    return this.router.handleMessage(credential, message)
  }

  private clearRetryTimer(wechatBotId: string): void {
    clearTimeout(this.connectRetryTimers.get(wechatBotId))
    this.connectRetryTimers.delete(wechatBotId)
    this.connectAttempts.delete(wechatBotId)
  }

  private teardownBotMemory(wechatBotId: string): void {
    this.clearRetryTimer(wechatBotId)
    this.lastErrors.delete(wechatBotId)
    this.pollers.get(wechatBotId)?.stop()
    this.pollers.delete(wechatBotId)
    this.botsCache.delete(wechatBotId)
    this.clients.delete(wechatBotId)
    this.bridge.clearBot(wechatBotId)
  }

  private scheduleConnectRetry(credential: WechatBotCredential): void {
    const attempt = this.connectAttempts.get(credential.wechatBotId) ?? 0
    this.clearRetryTimer(credential.wechatBotId)
    this.connectAttempts.set(credential.wechatBotId, attempt + 1)
    const baseMs = this.deps.connectRetryBaseMs ?? CONNECT_RETRY_BASE_MS
    const delayMs = Math.min(CONNECT_RETRY_MAX_MS, baseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.connectRetryTimers.delete(credential.wechatBotId)
      if (this.started && this.isEnabled() && this.botsCache.has(credential.wechatBotId)) {
        void this.connectBotWithRetry(credential)
      }
    }, delayMs)
    this.connectRetryTimers.set(credential.wechatBotId, timer)
  }

  private pauseAll(): void {
    this.connectRetryTimers.forEach((timer) => clearTimeout(timer))
    this.connectRetryTimers.clear()
    this.connectAttempts.clear()
    this.pollers.forEach((poller) => poller.stop())
    this.pollers.clear()
    this.bridge.stopWatching()
    this.botsCache.clear()
    this.clients.clear()
  }
}
