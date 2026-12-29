import { LarkOwnerDmRecoverySettings } from './lark-owner-dm-recovery-settings'
import { discardLarkOwnerRecoveryReplies } from './lark-owner-dm-recovery-replies'
import { LarkAppCleanup } from './lark-app-cleanup'
import { LarkOwnerDmRecovery } from './lark-owner-dm-recovery'
import { LarkOwnerDmSettingsController } from './lark-owner-dm-settings'
import { runSerializedByKey } from './lark-topic-turn'
import { LarkOwnerDmRoutingStore } from './lark-owner-dm-routing-store'
// Host lifecycle coordinator for Feishu/Lark: runs on Desktop and paired orca serve / orcad.
import { join } from 'node:path'
import { createLocalReplyBinding } from '../local-connectors/disconnect-replies'
import { listLarkAppStates } from './lark-app-runtime-states'
import { recheckLarkApproval } from './lark-approval-recheck'
import { recordLarkSendOutcome } from './lark-send-permission'
import { LarkBridge } from './lark-bridge'
import type { LarkAppRuntimeState, LarkHostServiceDeps } from './lark-host-service-types'
import type { LarkOwnerDmSelection, LarkOwnerDmSettings } from '#shared/connector-bot-lark-contract'
import { resolveLarkOwnerDmRoute } from './lark-owner-dm-route'
import { resolveLarkOwnerPlace } from './lark-message-text'
import { replyLarkNote, replyLarkText } from './lark-bridge-delivery'
import {
  completeLarkOwnerPairing,
  createLarkPlaceNamer,
  findLarkPersonName
} from './lark-identity-lookup'
import {
  defaultLarkCredentialStorePath,
  LarkCredentialStore,
  type LarkAppCredential
} from './lark-credential-store'
import { LarkEndpointOverrideError } from './lark-endpoint-overrides'
import { isLateLarkMessageGone } from './lark-recalled-message'
import { LarkRestClient } from './lark-rest-client'
import { startLarkMessageRuns, type LarkUnaskedMessage } from './lark-message-triggers'
import { openLarkAsyncQuestion } from './lark-prompt-delivery'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { larkConnectorOn } from './lark-switch'
import { LarkWsManager } from './lark-ws-manager'

export type { LarkAppRuntimeState, LarkHostServiceDeps } from './lark-host-service-types'

const CONNECT_RETRY_BASE_MS = 1_000
const CONNECT_RETRY_MAX_MS = 60_000

export class LarkHostService {
  readonly credentialStore: LarkCredentialStore
  private readonly ownerSettings: LarkOwnerDmSettingsController
  private readonly ownerRouting: LarkOwnerDmRoutingStore
  private readonly ownerRecovery: LarkOwnerDmRecovery
  private readonly recoverySettings: LarkOwnerDmRecoverySettings
  private readonly appCleanup: LarkAppCleanup
  readonly stateStore: LarkStateStore
  readonly wsManager: LarkWsManager
  readonly router: LarkRouter
  readonly bridge: LarkBridge
  readonly placeNames: ReturnType<typeof createLarkPlaceNamer>
  private readonly isEnabled: () => boolean
  private readonly replies = createLocalReplyBinding('lark', () => this.deps.replyJournal)
  private readonly ownerReplies = createLocalReplyBinding(
    'lark-owner-dm',
    () => this.deps.replyJournal
  )
  private readonly pendingConnections = new Map<string, LarkAppCredential>()
  private readonly connectionEpochs = new Map<string, number>()
  private readonly metadataQueues = new Map<string, Promise<void>>()
  private readonly appsCache = new Map<string, LarkAppCredential>()
  private readonly clients = new Map<string, LarkRestClient>()
  private readonly connectRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly connectAttempts = new Map<string, number>()
  private readonly approvalRecheckAt = new Map<string, number>()
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(private readonly deps: LarkHostServiceDeps) {
    this.isEnabled = deps.isEnabled ?? larkConnectorOn
    this.credentialStore =
      deps.credentialStore ??
      new LarkCredentialStore(defaultLarkCredentialStorePath(deps.userDataPath))
    this.ownerRouting = new LarkOwnerDmRoutingStore(this.credentialStore.path)
    this.ownerRecovery = new LarkOwnerDmRecovery(this.ownerRouting, () => deps.getBots())
    this.stateStore =
      deps.stateStore ?? new LarkStateStore(join(deps.userDataPath, 'lark-state.json'))
    this.appCleanup = new LarkAppCleanup({
      credentials: this.credentialStore,
      getApp: (id) => {
        const app = this.appsCache.get(id) ?? this.pendingConnections.get(id)
        return app && this.ownerRecovery.cleanupBinding(app)
      },
      listApps: () =>
        [...this.appsCache.values(), ...this.pendingConnections.values()].map((app) =>
          this.ownerRecovery.cleanupBinding(app)
        ),
      serialize: (id, work) => runSerializedByKey(this.metadataQueues, id, work),
      teardown: (id) => this.teardownAppMemory(id),
      discard: async (id, installationId, allowUnbound) => {
        await this.ownerReplies.discard(id, installationId, allowUnbound)
        await this.replies.discard(id, installationId, allowUnbound)
      },
      removeState: async (id) => {
        await this.ownerRouting.remove(id)
        this.stateStore.purgeApp(id)
      },
      changed: deps.onStateChanged
    })
    this.ownerSettings = new LarkOwnerDmSettingsController({
      getApp: (id) => this.appsCache.get(id),
      getBots: deps.getBots,
      chats: deps.ownerDmChats,
      seam: deps.seam,
      update: (id, patch, expected) => this.updateAppMetadata(id, patch, expected)
    })
    this.recoverySettings = new LarkOwnerDmRecoverySettings({
      recovery: this.ownerRecovery,
      credentials: this.credentialStore,
      routing: this.ownerRouting,
      getBots: deps.getBots,
      getApp: (id) => this.appsCache.get(id),
      normal: (botId, appId, selection) => this.ownerSettings.settings(botId, appId, selection),
      serialize: (id, work) => runSerializedByKey(this.metadataQueues, id, work),
      discardOwnerReplies: (app) =>
        discardLarkOwnerRecoveryReplies(this.ownerReplies.journal(), app),
      publish: (app) => {
        this.appsCache.set(
          app.appId,
          !app.ownerOpenId && !this.ownerRecovery.ready(app.appId)
            ? app
            : this.ownerRecovery.runtime(app)
        )
        this.replies.bind(app.appId, app.installationId)
        this.ownerReplies.bind(app.appId, app.installationId)
        deps.onStateChanged?.()
      }
    })
    this.placeNames = createLarkPlaceNamer(this.appsCache, this.clients, this.stateStore, deps)
    const localBotName = (appId: string): string | undefined => {
      const app = this.appsCache.get(appId)
      return app && (this.deps.getBots().find((b) => b.id === app.botId)?.name ?? app.botName)
    }
    this.bridge = new LarkBridge({
      resolveOwnerDm: (routed) => {
        this.ownerRecovery.validate(routed)
        return resolveLarkOwnerDmRoute(
          routed,
          (strict) => this.ownerSettings.routedApp(routed.app.appId, strict),
          deps.ownerDmChats
        )
      },
      ownerDmReady: this.ownerRecovery.ready,
      connectionCurrent: (id) => !this.closed && this.isEnabled() && this.clients.has(id),
      conversationAllowed: (id) => this.ownerSettings.conversationAllowed(id),
      captureCardUpdatePermission: this.ownerSettings.captureCardUpdate,
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (appId) => this.clients.get(appId) ?? null,
      listConnectedAppIds: () => [...this.clients.keys()],
      getBotNameForApp: (appId) => localBotName(appId) ?? 'Orca',
      resolveLocalBotName: localBotName,
      resolveActorName: (appId, openId) =>
        findLarkPersonName(appId, openId, {
          app: this.appsCache.get(appId),
          bots: this.deps.getBots(),
          stateStore: this.stateStore
        }),
      getRouter: () => this.router,
      getInstallationId: (appId) => this.appsCache.get(appId)?.installationId,
      replyJournal: this.replies.journal,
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
      asAsker: (event) => this.bridge.asAsker(event),
      isMessageGone: (event) =>
        isLateLarkMessageGone(this.clients.get(event.appId), event, (deps.now ?? Date.now)()),
      answeredByTyping: (routed) => this.bridge.answeredByTyping(routed),
      onAuthorizedMessage: (routed) => {
        this.recheck(routed.app)
        return this.bridge.dispatchInbound(routed)
      },
      onUnaskedMessage: (heard) => this.startMessageRuns(heard),
      hasChat: this.hasChat,
      sendNotice: (app, event, text) =>
        replyLarkText(this.clients.get(app.appId), event.messageId, text),
      sendNote: (app, event, text) =>
        replyLarkNote(this.clients.get(app.appId), event.messageId, text),
      onOwnerPaired: (app, ownerOpenId, chatId) =>
        completeLarkOwnerPairing(this, app, ownerOpenId, chatId, this.deps.onOwnerPaired),
      onPromptAnswer: (...args) => this.bridge.answerPrompt(...args),
      onStalePromptTap: (_, ext, id) => openLarkAsyncQuestion(this.deps, ext, id),
      onStopRequested: (...args) => this.bridge.cancelConversation(...args),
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
    this.replies.clear()
    this.ownerReplies.clear()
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

  private hasChat = (externalId: string): boolean =>
    Boolean(this.deps.seam()?.linkedChat({ source: 'lark', externalId }))

  private async startMessageRuns(heard: LarkUnaskedMessage): Promise<void> {
    const client = this.clients.get(heard.app.appId)
    const { messageTriggers: triggers, now = Date.now } = this.deps
    if (client && triggers) {
      await startLarkMessageRuns(
        {
          triggers,
          client,
          now,
          stateStore: this.stateStore,
          placeName: (externalId, id) =>
            this.placeNames.resolve(externalId, { kind: 'channel', id }),
          hasChat: this.hasChat
        },
        heard
      )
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
    const epoch = this.connectionEpochs.get(credential.appId)
    try {
      return await this.connectApp(credential)
    } catch (error: unknown) {
      if (error instanceof LarkEndpointOverrideError) {
        console.warn('[lark] refusing to connect:', error.message)
        this.wsManager.recordFailure(credential.appId, error.message)
        return false
      }
      console.warn('[lark] connect failed; retrying', credential.appId, error)
      if (this.connectionEpochs.get(credential.appId) === epoch) {
        this.scheduleConnectRetry(credential)
      }
      return false
    }
  }

  connectApp(credential: LarkAppCredential): Promise<boolean> {
    const epoch = this.connectionEpochs.get(credential.appId)
    this.pendingConnections.set(credential.appId, credential)
    return runSerializedByKey(this.metadataQueues, credential.appId, () =>
      this.connectAppNow(credential, epoch)
    )
  }

  private async connectAppNow(credential: LarkAppCredential, epoch?: number): Promise<boolean> {
    const currentEpoch = () => this.connectionEpochs.get(credential.appId) === epoch
    if (!currentEpoch() || this.closed || !this.isEnabled()) {
      return false
    }
    const previous = this.appsCache.get(credential.appId)
    const raw = await this.credentialStore.getApp(credential.appId)
    const transient =
      !credential.installationId &&
      !credential.ownerDmBindingId &&
      !credential.ownerDmSelection &&
      (!previous ||
        (!previous.installationId && !previous.ownerDmBindingId && !previous.ownerDmSelection))
    const stored = raw
      ? await this.recoverySettings.load(
          raw,
          () => currentEpoch() && !this.closed && this.isEnabled()
        )
      : transient
        ? credential
        : null
    if (!stored || !currentEpoch() || this.closed || !this.isEnabled()) {
      return false
    }
    if (!currentEpoch() || this.closed || !this.isEnabled()) {
      return false
    }
    const latest = this.appsCache.get(credential.appId)
    credential = latest && latest !== previous ? latest : stored
    const { appId, appSecret, region } = credential
    const baseUrl = this.deps.domainOverride
    const login = { appId, appSecret, region }
    const client = new LarkRestClient({
      ...login,
      ...(baseUrl ? { baseUrl } : {}),
      onQuotaChange: this.deps.onStateChanged
    })
    this.clearRetryTimer(appId)
    const current = this.appsCache.get(appId)
    const samePair =
      current &&
      current.installationId === credential.installationId &&
      current.botId === credential.botId &&
      current.region === credential.region &&
      current.ownerOpenId === credential.ownerOpenId &&
      current.ownerDmBindingId === credential.ownerDmBindingId
    this.appsCache.set(
      appId,
      samePair
        ? {
            ...credential,
            ownerDmSelection: current.ownerDmSelection,
            ownerDmRevision: current.ownerDmRevision
          }
        : credential
    )
    this.replies.bind(appId, credential.installationId)
    this.ownerReplies.bind(appId, credential.installationId)
    if (!credential.ownerOpenId && this.ownerRecovery.ready(appId)) {
      this.router.ensurePairingCode(appId)
    }
    this.clients.set(appId, client)
    this.bridge.startWatching(true)
    const started = await this.wsManager.connectApp({ ...login, domainOverride: baseUrl })
    if (!currentEpoch()) {
      this.wsManager.disconnectApp(appId)
      return false
    }
    this.pendingConnections.delete(appId)
    this.connectAttempts.delete(appId)
    void this.bridge.drainReplies(appId)
    return started
  }

  disconnectApp = (appId: string, options?: { deleteCredentials?: boolean }) =>
    this.appCleanup.disconnect(appId, options)

  forgetBot = (botId: string): Promise<string[]> => this.appCleanup.forgetBot(botId)

  get domainOverride(): string | undefined {
    return this.deps.domainOverride
  }
  getRestClient = (appId: string): LarkRestClient | null => this.clients.get(appId) ?? null

  ownerDmSettings(
    botId: string,
    appId: string,
    selection?: LarkOwnerDmSelection,
    confirmRecovery?: string
  ): Promise<LarkOwnerDmSettings> {
    return this.recoverySettings.settings(botId, appId, selection, confirmRecovery)
  }

  updateAppMetadata(
    appId: string,
    patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
    expected?: (existing: LarkAppCredential) => boolean
  ): Promise<LarkAppCredential | null> {
    return runSerializedByKey(this.metadataQueues, appId, () =>
      this.writeAppMetadata(appId, patch, expected)
    )
  }

  private async writeAppMetadata(
    appId: string,
    patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
    expected?: (existing: LarkAppCredential) => boolean
  ): Promise<LarkAppCredential | null> {
    const existing = await this.credentialStore.getApp(appId)
    if (!existing || (expected && !expected(existing))) {
      return null
    }
    const routingChanged = [
      'ownerOpenId',
      'ownerDmBindingId',
      'ownerDmSelection',
      'ownerDmRevision',
      'botId',
      'region'
    ].some((key) => Object.hasOwn(patch, key))
    if (routingChanged) {
      await this.ownerRouting.remove(appId, true)
    }
    const updated = await this.credentialStore.updateApp(appId, patch, expected)
    if (updated) {
      const cached = this.appsCache.get(appId)
      if (cached) {
        if (cached.installationId !== updated.installationId) {
          this.bridge.clearApp(appId)
          this.replies.bind(appId, updated.installationId)
          this.ownerReplies.bind(appId, updated.installationId)
        }
        this.appsCache.set(appId, this.ownerRecovery.runtime(updated))
        if (cached.ownerDmBindingId !== updated.ownerDmBindingId) {
          void this.bridge.drainReplies(appId)
        }
      }
      this.deps.onStateChanged?.()
      if (routingChanged) {
        await this.ownerRouting.save(updated).catch((error) => {
          console.warn('[lark] routing recovery record unavailable', error)
        })
      }
    }
    return updated
  }

  listAppStates = (botId?: string): Promise<LarkAppRuntimeState[]> =>
    listLarkAppStates(this, this.clients, botId)

  private recheck(app: LarkAppCredential): void {
    const opts = { lastCheckedAt: this.approvalRecheckAt, now: this.deps.now?.() }
    void recheckLarkApproval(this, app, opts)
  }

  private clearRetryTimer(appId: string): void {
    clearTimeout(this.connectRetryTimers.get(appId))
    this.connectRetryTimers.delete(appId)
  }

  private teardownAppMemory(appId: string): void {
    this.connectionEpochs.set(appId, (this.connectionEpochs.get(appId) ?? 0) + 1)
    this.pendingConnections.delete(appId)
    this.clearRetryTimer(appId)
    ;[this.connectAttempts, this.approvalRecheckAt, this.appsCache, this.clients].forEach((m) =>
      m.delete(appId)
    )
    this.wsManager.disconnectApp(appId)
    this.placeNames.clearApp(appId)
    invalidateLarkDirectory(appId)
    this.router.clearAppMemory(appId)
    this.bridge.clearApp(appId)
  }

  private scheduleConnectRetry(app: LarkAppCredential): void {
    this.clearRetryTimer(app.appId)
    const attempt = this.connectAttempts.get(app.appId) ?? 0
    this.connectAttempts.set(app.appId, attempt + 1)
    const baseMs = this.deps.connectRetryBaseMs ?? CONNECT_RETRY_BASE_MS
    const delayMs = Math.min(CONNECT_RETRY_MAX_MS, baseMs * 2 ** attempt)
    const epoch = this.connectionEpochs.get(app.appId)
    const timer = setTimeout(() => {
      this.connectRetryTimers.delete(app.appId)
      if (this.started && this.isEnabled() && this.connectionEpochs.get(app.appId) === epoch) {
        void this.connectAppWithRetry(this.appsCache.get(app.appId) ?? app)
      }
    }, delayMs)
    timer.unref?.()
    this.connectRetryTimers.set(app.appId, timer)
  }

  private pauseAll(): void {
    for (const id of this.pendingConnections.keys()) {
      this.connectionEpochs.set(id, (this.connectionEpochs.get(id) ?? 0) + 1)
    }
    this.pendingConnections.clear()
    this.connectRetryTimers.forEach((timer) => clearTimeout(timer))
    this.connectRetryTimers.clear()
    this.connectAttempts.clear()
    this.wsManager.disconnectAll()
    this.bridge.stopWatching()
    ;[this.appsCache, this.clients, this.placeNames].forEach((m) => m.clear())
  }
}
