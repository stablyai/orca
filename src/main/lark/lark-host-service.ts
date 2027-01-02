// Host lifecycle coordinator for Feishu/Lark: runs on Desktop and paired orca serve / orcad.
import { BOT_IS_UNAVAILABLE } from '#shared/bots/move/bot-move'
import { larkToast } from './lark-card-tap-responses'
import { join } from 'node:path'
import { larkAppOfKey } from '#shared/connector-bot-lark-contract'
import { localItemCards } from '../bots/items/bot-item-local-cards'
import { createLocalReplyBinding } from '../local-connectors/disconnect-replies'
import { listLarkAppStates } from './lark-app-runtime-states'
import { recheckLarkApproval } from './lark-approval-recheck'
import { recordLarkSendOutcome } from './lark-send-permission'
import { LarkBridge } from './lark-bridge'
import type { LarkAppRuntimeState, LarkHostServiceDeps } from './lark-host-service-types'
import { replyLarkNote, replyLarkText, showLarkPrivateNote } from './lark-bridge-delivery'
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
import { quotesLarkAssistant } from './lark-group-stream'
import { isLateLarkMessageGone } from './lark-recalled-message'
import { LarkRestClient } from './lark-rest-client'
import { larkReplyAccount, resolveLarkOwnerPlace } from './lark-message-text'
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
  readonly stateStore: LarkStateStore
  readonly wsManager: LarkWsManager
  readonly router: LarkRouter
  readonly bridge: LarkBridge
  readonly placeNames: ReturnType<typeof createLarkPlaceNamer>
  private readonly isEnabled: () => boolean
  private readonly replies = createLocalReplyBinding('lark', () => this.deps.replyJournal)
  private readonly appsCache = new Map<string, LarkAppCredential>()
  private readonly clients = new Map<string, LarkRestClient>()
  private readonly connectRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly connectAttempts = new Map<string, number>()
  private readonly approvalRecheckAt = new Map<string, number>()
  /** How often each app was disconnected, so that no older list of the saved apps brings it back. */
  private readonly disconnects = new Map<string, number>()
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(private readonly deps: LarkHostServiceDeps) {
    this.isEnabled = deps.isEnabled ?? larkConnectorOn
    this.credentialStore =
      deps.credentialStore ??
      new LarkCredentialStore(defaultLarkCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new LarkStateStore(join(deps.userDataPath, 'lark-state.json'))
    this.placeNames = createLarkPlaceNamer(this.appsCache, this.clients, this.stateStore, deps)
    const localBotName = (appId: string): string | undefined => {
      const app = this.appsCache.get(appId)
      return app && (this.deps.getBots().find((b) => b.id === app.botId)?.name ?? app.botName)
    }
    this.bridge = new LarkBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (appId) => this.clients.get(appId) ?? null,
      listConnectedAppIds: () => [...this.clients.keys()],
      getBotNameForApp: (appId) => localBotName(appId) ?? 'Orca',
      getBotIdForApp: (appId) => this.appsCache.get(appId)?.botId,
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
      quietMs: deps.quietMs,
      topicHistoryTimeoutMs: deps.topicHistoryTimeoutMs
    })
    this.router = new LarkRouter({
      stateStore: this.stateStore,
      getApp: (appId) => this.appsCache.get(appId) ?? null,
      getBot: (botId) => this.deps.getBots().find((b) => b.id === botId) ?? null,
      asAsker: (event) => this.bridge.asAsker(event),
      quotesAssistant: (app, event) => quotesLarkAssistant(this.clients.get(app.appId), app, event),
      isMessageGone: (event) =>
        isLateLarkMessageGone(this.clients.get(event.appId), event, (deps.now ?? Date.now)()),
      answeredByTyping: (routed) => this.bridge.answeredByTyping(routed),
      onAuthorizedMessage: (routed) => {
        this.recheck(routed.app)
        return this.bridge.dispatchInbound(routed)
      },
      onUnaskedMessage: (heard) => this.startMessageRuns(heard),
      hasChat: this.hasChat,
      sendNotice: (app, event, text, kind) => {
        const client = this.clients.get(app.appId)
        return kind === 'not_allowed' && event.chatType === 'group'
          ? showLarkPrivateNote(client, event.chatId, event.senderOpenId, text)
          : replyLarkText(client, event.messageId, text)
      },
      sendNote: (app, event, text) =>
        replyLarkNote(this.clients.get(app.appId), event.messageId, text),
      onOwnerPaired: (app, ownerOpenId, chatId) =>
        completeLarkOwnerPairing(this, app, ownerOpenId, chatId, this.deps.onOwnerPaired),
      onPromptAnswer: (...args) => this.bridge.answerPrompt(...args),
      onStalePromptTap: (_, ext, id) => openLarkAsyncQuestion(this.deps, ext, id),
      onStopRequested: (...args) => this.bridge.cancelConversation(...args),
      now: deps.now
    })
    const turnsAway = (appId: string) =>
      Boolean(deps.turnsAway?.(this.appsCache.get(appId)?.botId ?? ''))
    this.wsManager = new LarkWsManager({
      turnsAway,
      stateStore: this.stateStore,
      isEnabled: this.isEnabled,
      now: deps.now,
      failedRestartDelayMs: deps.failedRestartDelayMs,
      handlers: {
        onStateChange: (appId, state) => {
          if (state === 'connected') {
            void this.bridge.drainReplies(appId)
            localItemCards()?.connected(larkReplyAccount(appId))
          } else if (state === 'disconnected') {
            localItemCards()?.disconnected(larkReplyAccount(appId))
          }
          this.deps.onStateChanged?.()
        },
        onMessage: (event) => this.router.handleMessage(event),
        onCardAction: (event) =>
          turnsAway(event.appId)
            ? larkToast('warning', BOT_IS_UNAVAILABLE)
            : this.router.handleCardAction(event),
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
      await this.connectSavedApps()
    }
  }

  stop(): void {
    this.started = false
    this.pauseAll()
    this.replies.clear()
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

  /** Known also while the saved logins don't open. */
  isRunByAnother(appId: string, botId: string): boolean {
    const running = this.appsCache.get(appId)
    return running !== undefined && running.botId !== botId
  }

  /** A bot that is being moved stays as it is: a message it gets here would call the move off. */
  syncSavedApps = (): Promise<void> =>
    this.connectSavedApps((botId) => this.deps.isMoving?.(botId) ?? false)

  private async connectSavedApps(isLeftOut?: (botId: string) => boolean): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    if (!this.stateLoaded) {
      this.stateLoaded = true
      await this.stateStore.load()
    }
    const before = new Map(this.disconnects)
    for (const app of await this.credentialStore.listApps()) {
      const { appId, botId } = app
      const isStale = this.disconnects.get(appId) !== before.get(appId)
      if (isStale || this.appsCache.has(appId) || isLeftOut?.(botId)) {
        continue
      }
      // Asked anew for each: one that left for another computer meanwhile must not be connected here again.
      const bot = this.deps.getBots().find(({ id }) => id === app.botId)
      // An older Orca that removed the app could not delete a login it doesn't know of.
      const removed =
        larkAppOfKey(app.appId).serverAddress &&
        !(bot?.larkApps ?? []).some((link) => link.appId === app.appId)
      if (bot && !removed && (await this.connectAppWithRetry(app))) {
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
      if (error instanceof LarkEndpointOverrideError) {
        console.warn('[lark] refusing to connect:', error.message)
        this.wsManager.recordFailure(credential.appId, error.message)
        return false
      }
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
    const baseUrl = this.deps.domainOverride
    const login = { appId, appSecret, region }
    const client = new LarkRestClient({
      ...login,
      ...(baseUrl ? { baseUrl } : {}),
      onQuotaChange: this.deps.onStateChanged
    })
    this.clearRetryTimer(appId)
    this.appsCache.set(appId, credential)
    this.replies.bind(appId, credential.installationId)
    if (!credential.ownerOpenId) {
      this.router.ensurePairingCode(appId)
    }
    this.clients.set(appId, client)
    this.bridge.startWatching(true)
    const started = await this.wsManager.connectApp({ ...login, domainOverride: baseUrl })
    this.connectAttempts.delete(appId)
    void this.bridge.drainReplies(appId)
    return started
  }

  async disconnectApp(appId: string, options: { deleteCredentials?: boolean } = {}): Promise<void> {
    this.teardownAppMemory(appId)
    await this.replies.runWithDiscard(appId, async () => {
      if (options.deleteCredentials) {
        await this.credentialStore.deleteApp(appId)
        // Again: the saved apps may have been read before this one was deleted.
        this.teardownAppMemory(appId)
        this.stateStore.purgeApp(appId)
      }
    })
    this.deps.onStateChanged?.()
  }

  /** The bot went to another computer: nothing is read from its chats here any more. */
  leaveBot(botId: string): void {
    for (const app of this.appsCache.values()) {
      if (app.botId === botId) {
        this.teardownAppMemory(app.appId)
      }
    }
  }

  async forgetBot(botId: string): Promise<string[]> {
    const active = [...this.appsCache.values()].filter((e) => e.botId === botId).map((e) => e.appId)
    active.forEach((appId) => this.teardownAppMemory(appId))
    const discards = active.map((appId) => this.replies.discard(appId))
    let storedIds: string[] = []
    try {
      storedIds = await this.credentialStore.deleteAppsForBot(botId)
    } finally {
      for (const appId of new Set([...active, ...storedIds])) {
        this.teardownAppMemory(appId)
        this.stateStore.purgeApp(appId)
        discards.push(this.replies.discard(appId, null))
      }
      await Promise.all(discards)
      this.deps.onStateChanged?.()
    }
    return [...new Set([...active, ...storedIds])]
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
    this.disconnects.set(appId, (this.disconnects.get(appId) ?? 0) + 1)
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
    const timer = setTimeout(() => {
      this.connectRetryTimers.delete(app.appId)
      if (this.started && this.isEnabled() && this.appsCache.has(app.appId)) {
        void this.connectAppWithRetry(app)
      }
    }, delayMs)
    timer.unref?.()
    this.connectRetryTimers.set(app.appId, timer)
  }

  private pauseAll(): void {
    this.connectRetryTimers.forEach((timer) => clearTimeout(timer))
    this.connectRetryTimers.clear()
    this.connectAttempts.clear()
    this.wsManager.disconnectAll()
    this.bridge.stopWatching()
    ;[this.appsCache, this.clients, this.placeNames].forEach((m) => m.clear())
  }
}
