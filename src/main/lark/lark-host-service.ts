// Host lifecycle coordinator for Feishu/Lark: runs on Desktop and paired orca serve / orcad.
import { join } from 'node:path'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  clearLarkConnectRetry,
  forgetLarkBotApps,
  listLarkAppStates,
  scheduleLarkConnectRetry
} from './lark-app-runtime-states'
import { hasLarkAppIdentityChanged, recheckLarkApproval } from './lark-approval-recheck'
import { recordLarkSendOutcome } from './lark-send-permission'
import { LarkBridge } from './lark-bridge'
import type { LarkAppRuntimeState, LarkHostServiceDeps } from './lark-host-service-types'
import { replyLarkNote, replyLarkText } from './lark-bridge-delivery'
import {
  completeLarkOwnerPairing,
  createLarkPlaceNamer,
  resolveLarkActorName
} from './lark-identity-lookup'
import {
  defaultLarkCredentialStorePath,
  LarkCredentialStore,
  type LarkAppCredential
} from './lark-credential-store'
import { LarkRestClient } from './lark-rest-client'
import { resolveLarkOwnerPlace } from './lark-message-text'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { larkConnectorOn } from './lark-switch'
import { LarkWsManager } from './lark-ws-manager'

export type { LarkAppRuntimeState, LarkHostServiceDeps } from './lark-host-service-types'

export class LarkHostService {
  readonly credentialStore: LarkCredentialStore
  readonly stateStore: LarkStateStore
  readonly wsManager: LarkWsManager
  readonly router: LarkRouter
  readonly bridge: LarkBridge
  readonly placeNames: ReturnType<typeof createLarkPlaceNamer>
  private readonly deps: LarkHostServiceDeps
  private readonly isEnabled: () => boolean
  private readonly appsCache = new Map<string, LarkAppCredential>()
  private readonly clients = new Map<string, LarkRestClient>()
  private readonly connectRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly connectAttempts = new Map<string, number>()
  private readonly approvalRecheckAt = new Map<string, number>()
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(deps: LarkHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? larkConnectorOn
    this.credentialStore =
      deps.credentialStore ??
      new LarkCredentialStore(defaultLarkCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new LarkStateStore(join(deps.userDataPath, 'lark-state.json'))
    this.placeNames = createLarkPlaceNamer(this.appsCache, this.clients, this.stateStore, deps)
    this.bridge = new LarkBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (appId) => this.clients.get(appId) ?? null,
      listConnectedAppIds: () => [...this.clients.keys()],
      getBotNameForApp: (appId) => this.resolveLocalBotName(appId) ?? 'Orca',
      resolveLocalBotName: (appId) => this.resolveLocalBotName(appId),
      resolveActorName: (appId, openId) =>
        resolveLarkActorName(appId, openId, {
          app: this.appsCache.get(appId),
          bots: this.deps.getBots(),
          stateStore: this.stateStore
        }),
      getRouter: () => this.router,
      replyJournal:
        deps.replyJournal ??
        (() => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null),
      onSendOutcome: (appId, outcome) =>
        recordLarkSendOutcome(
          this.updateAppMetadata.bind(this),
          this.appsCache.get(appId),
          outcome
        ),
      now: deps.now,
      outboxRetryBaseMs: deps.outboxRetryBaseMs,
      topicHistoryTimeoutMs: deps.topicHistoryTimeoutMs
    })
    this.router = new LarkRouter({
      stateStore: this.stateStore,
      getApp: (appId) => this.appsCache.get(appId) ?? null,
      getBot: (botId) => this.deps.getBots().find((b) => b.id === botId) ?? null,
      onAuthorizedMessage: (routed) => {
        this.recheck(routed.app)
        return this.bridge.dispatchInbound(routed)
      },
      sendNotice: (app, event, text) =>
        replyLarkText(this.clients.get(app.appId), event.messageId, text),
      sendNote: (app, event, text) =>
        replyLarkNote(this.clients.get(app.appId), event.messageId, text),
      onOwnerPaired: (app, ownerOpenId, chatId) =>
        completeLarkOwnerPairing(this, app, ownerOpenId, chatId, this.deps.onOwnerPaired),
      onPromptAnswer: (prompt, optionId, actorOpenId) =>
        this.bridge.answerPrompt(prompt, optionId, actorOpenId),
      onStopRequested: (appId, externalId, openMessageId, turnId) =>
        this.bridge.cancelConversation(appId, externalId, openMessageId, turnId),
      now: deps.now
    })
    this.wsManager = new LarkWsManager({
      stateStore: this.stateStore,
      isEnabled: this.isEnabled,
      now: deps.now,
      failedRestartDelayMs: deps.failedRestartDelayMs,
      handlers: {
        onStateChange: (appId, state) => {
          if (state === 'connected') {
            void this.bridge.drainReplies(appId)
          }
          this.deps.onStateChanged?.()
        },
        onMessage: (event) => this.router.handleMessage(event),
        onCardAction: (event) => this.router.handleCardAction(event),
        onBotChat: (event) => invalidateLarkDirectory(event.appId)
      }
    })
  }

  async start(): Promise<void> {
    if (this.started) {
      return
    }
    this.started = true
    if (this.isEnabled()) {
      await this.syncSavedApps()
    }
  }

  stop(): void {
    this.started = false
    this.pauseAll()
    if (!this.closed) {
      this.closed = true
      this.stateStore.close()
    }
  }

  /** Wakes the outbox drainer after the shared journal fills Lark reply rows. */
  repliesFilled(): void {
    if (this.isEnabled()) {
      void this.bridge.drainReplies()
    }
  }

  ownerPlace = (botId: string) =>
    this.closed || !this.isEnabled()
      ? Promise.resolve(null)
      : resolveLarkOwnerPlace(this.appsCache, this.credentialStore, this.stateStore, botId)

  async syncSavedApps(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    if (!this.stateLoaded) {
      this.stateLoaded = true
      await this.stateStore.load()
    }
    const apps = await this.credentialStore.listApps()
    const validBotIds = new Set(this.deps.getBots().map((b) => b.id))
    for (const app of apps) {
      if (validBotIds.has(app.botId) && (await this.connectAppWithRetry(app))) {
        this.recheck(app)
      }
    }
  }

  async connectAppWithRetry(credential: LarkAppCredential): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    try {
      return await this.connectApp(credential)
    } catch (error: unknown) {
      console.warn('[lark] connect failed; retrying', credential.appId, error)
      this.scheduleConnectRetry(credential)
      return false
    }
  }

  async connectApp(credential: LarkAppCredential): Promise<boolean> {
    if (this.closed || !this.isEnabled()) {
      return false
    }
    const { appId, appSecret, region } = credential
    clearLarkConnectRetry(this.connectRetryTimers, appId)
    const previous = this.appsCache.get(appId)
    if (previous || this.clients.has(appId)) {
      this.resetAppRuntime(appId, hasLarkAppIdentityChanged(previous, credential))
    }
    this.appsCache.set(appId, credential)
    if (!credential.ownerOpenId) {
      this.router.ensurePairingCode(appId)
    }
    const baseUrl = this.deps.domainOverride
    this.clients.set(
      appId,
      new LarkRestClient({ appId, appSecret, region, ...(baseUrl ? { baseUrl } : {}) })
    )
    this.bridge.startWatching(true)
    const started = await this.wsManager.connectApp({
      appId,
      appSecret,
      region,
      domainOverride: baseUrl
    })
    this.connectAttempts.delete(appId)
    void this.bridge.drainReplies(appId)
    return started
  }

  async disconnectApp(appId: string, options: { deleteCredentials?: boolean } = {}): Promise<void> {
    this.teardownAppMemory(appId)
    if (options.deleteCredentials) {
      await this.credentialStore.deleteApp(appId)
      this.stateStore.purgeApp(appId)
    }
    this.deps.onStateChanged?.()
  }

  forgetBot(botId: string): Promise<string[]> {
    return forgetLarkBotApps({
      botId,
      appsCache: this.appsCache,
      credentialStore: this.credentialStore,
      stateStore: this.stateStore,
      teardownApp: (appId) => this.teardownAppMemory(appId),
      onStateChanged: this.deps.onStateChanged
    })
  }

  get domainOverride(): string | undefined {
    return this.deps.domainOverride
  }
  getRestClient = (appId: string): LarkRestClient | null => this.clients.get(appId) ?? null

  async updateAppMetadata(
    appId: string,
    patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
    expected?: (existing: LarkAppCredential) => boolean
  ): Promise<LarkAppCredential | null> {
    const updated = await this.credentialStore.updateApp(appId, patch, expected)
    if (updated) {
      const cached = this.appsCache.get(appId)
      if (cached && (!expected || expected(cached))) {
        this.appsCache.set(appId, updated)
      }
      this.deps.onStateChanged?.()
    }
    return updated
  }

  listAppStates(botId?: string): Promise<LarkAppRuntimeState[]> {
    return listLarkAppStates(this, this.clients, botId)
  }

  private recheck(app: LarkAppCredential): void {
    const opts = { lastCheckedAt: this.approvalRecheckAt, now: this.deps.now?.() }
    void recheckLarkApproval(this, app, opts)
  }

  private resetAppRuntime(appId: string, clearApprovalRecheck = false): void {
    if (clearApprovalRecheck) {
      this.approvalRecheckAt.delete(appId)
    }
    this.placeNames.clearApp(appId)
    invalidateLarkDirectory(appId)
    this.router.clearAppMemory(appId)
    this.bridge.clearApp(appId)
  }

  private teardownAppMemory(appId: string): void {
    clearLarkConnectRetry(this.connectRetryTimers, appId)
    ;[this.connectAttempts, this.appsCache, this.clients].forEach((m) => m.delete(appId))
    this.wsManager.disconnectApp(appId)
    this.resetAppRuntime(appId, true)
  }

  private scheduleConnectRetry(app: LarkAppCredential): void {
    scheduleLarkConnectRetry({
      timers: this.connectRetryTimers,
      attempts: this.connectAttempts,
      appId: app.appId,
      baseMs: this.deps.connectRetryBaseMs,
      onFire: () => {
        if (this.started && this.isEnabled() && this.appsCache.has(app.appId)) {
          void this.connectAppWithRetry(app)
        }
      }
    })
  }

  private resolveLocalBotName(appId: string): string | undefined {
    const app = this.appsCache.get(appId)
    return app
      ? (this.deps.getBots().find((b) => b.id === app.botId)?.name ?? app.botName)
      : undefined
  }

  private pauseAll(): void {
    this.connectRetryTimers.forEach((timer) => clearTimeout(timer))
    this.appsCache.forEach((_v, appId) => this.router.clearAppMemory(appId))
    this.wsManager.disconnectAll()
    this.bridge.stopWatching()
    ;[
      this.connectRetryTimers,
      this.connectAttempts,
      this.appsCache,
      this.clients,
      this.placeNames
    ].forEach((s) => s.clear())
  }
}
