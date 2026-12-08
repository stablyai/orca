// Host lifecycle coordinator for Feishu/Lark: runs on Desktop and paired orca serve / orcad.
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LarkBridge } from './lark-bridge'
import {
  defaultLarkCredentialStorePath,
  LarkCredentialStore,
  type LarkAppCredential
} from './lark-credential-store'
import { LarkRestClient, type LarkApiErrorRecord } from './lark-rest-client'
import { LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { larkConnectorOn, onLarkConnectorSwitched } from './lark-switch'
import {
  LarkWsManager,
  type LarkWsConnectionState,
  type LarkWsHistoryEntry
} from './lark-ws-manager'

const CONNECT_RETRY_BASE_MS = 1_000
const CONNECT_RETRY_MAX_MS = 60_000

export type LarkHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: LarkCredentialStore
  stateStore?: LarkStateStore
  isEnabled?: () => boolean
  domainOverride?: string
  now?: () => number
  connectRetryBaseMs?: number
  outboxRetryBaseMs?: number
  onOwnerPaired?: (botId: string, appId: string, ownerOpenId: string) => Promise<void>
}

export type LarkAppRuntimeState = Omit<LarkAppCredential, 'appSecret' | 'updatedAt'> & {
  wsState: LarkWsConnectionState
  wsHistory: LarkWsHistoryEntry[]
  apiErrors: LarkApiErrorRecord[]
}

export class LarkHostService {
  readonly credentialStore: LarkCredentialStore
  readonly stateStore: LarkStateStore
  readonly wsManager: LarkWsManager
  readonly router: LarkRouter
  readonly bridge: LarkBridge
  private readonly deps: LarkHostServiceDeps
  private readonly isEnabled: () => boolean
  private readonly connectRetryBaseMs: number
  private readonly appsCache = new Map<string, LarkAppCredential>()
  private readonly clients = new Map<string, LarkRestClient>()
  private readonly connectRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly connectAttempts = new Map<string, number>()
  private unwatchSwitch: (() => void) | null = null
  private started = false
  private closed = false

  constructor(deps: LarkHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? larkConnectorOn
    this.connectRetryBaseMs = deps.connectRetryBaseMs ?? CONNECT_RETRY_BASE_MS
    this.credentialStore =
      deps.credentialStore ?? new LarkCredentialStore(defaultLarkCredentialStorePath())
    this.stateStore =
      deps.stateStore ?? new LarkStateStore(join(deps.userDataPath, 'lark-state.sqlite'))
    this.bridge = new LarkBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (appId) => this.clients.get(appId) ?? null,
      listConnectedAppIds: () => [...this.clients.keys()],
      getBotNameForApp: (appId) => {
        const app = this.appsCache.get(appId)
        return (
          (app && this.deps.getBots().find((b) => b.id === app.botId)?.name) ??
          app?.botName ??
          'Orca'
        )
      },
      getRouter: () => this.router,
      replyJournal:
        deps.replyJournal ??
        (() => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null),
      now: deps.now,
      outboxRetryBaseMs: deps.outboxRetryBaseMs
    })
    this.router = new LarkRouter({
      stateStore: this.stateStore,
      getApp: (appId) => this.appsCache.get(appId) ?? null,
      getBot: (botId) => this.deps.getBots().find((b) => b.id === botId) ?? null,
      onAuthorizedMessage: (routed) => this.bridge.dispatchInbound(routed),
      sendUnauthorizedNotice: async (app, event, text) => {
        await this.clients
          .get(app.appId)
          ?.replyMessage({
            messageId: event.messageId,
            msgType: 'text',
            content: JSON.stringify({ text }),
            replyInThread: false
          })
          .catch(() => undefined)
      },
      onOwnerPaired: async (app, ownerOpenId, chatId) => {
        const updated = await this.credentialStore.updateApp(app.appId, { ownerOpenId })
        if (updated) {
          this.appsCache.set(app.appId, updated)
        }
        await this.deps.onOwnerPaired?.(app.botId, app.appId, ownerOpenId)
        await this.clients
          .get(app.appId)
          ?.sendMessage({
            receiveIdType: 'chat_id',
            receiveId: chatId,
            msgType: 'text',
            content: JSON.stringify({ text: 'Owner linked. You can message me here anytime.' })
          })
          .catch(() => undefined)
      },
      onPromptAnswer: (prompt, optionId, actorOpenId) =>
        this.bridge.answerPrompt(prompt, optionId, actorOpenId),
      onStopRequested: (appId, externalId) => this.bridge.cancelConversation(appId, externalId),
      now: deps.now
    })
    this.wsManager = new LarkWsManager({
      stateStore: this.stateStore,
      isEnabled: this.isEnabled,
      now: deps.now,
      handlers: {
        onMessage: (event) => this.router.handleMessage(event),
        onCardAction: (event) => this.router.handleCardAction(event)
      }
    })
  }

  async start(): Promise<void> {
    if (this.started) {
      return
    }
    this.started = true
    this.unwatchSwitch = onLarkConnectorSwitched((on) => {
      if (on) {
        void this.syncSavedApps().catch((e: unknown) =>
          console.warn('[lark] switch-on start failed', e)
        )
      } else {
        this.pauseAll()
      }
    })
    if (this.isEnabled()) {
      await this.syncSavedApps()
    }
  }

  stop(): void {
    this.unwatchSwitch?.()
    this.unwatchSwitch = null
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

  async syncSavedApps(): Promise<void> {
    if (!this.isEnabled()) {
      return
    }
    const apps = await this.credentialStore.listApps()
    const validBotIds = new Set(this.deps.getBots().map((b) => b.id))
    for (const app of apps) {
      if (!validBotIds.has(app.botId)) {
        continue
      }
      await this.connectApp(app).catch((error: unknown) => {
        console.warn('[lark] failed to connect app; scheduling retry', { appId: app.appId, error })
        this.scheduleConnectRetry(app)
      })
    }
  }

  async connectApp(credential: LarkAppCredential): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    const timer = this.connectRetryTimers.get(credential.appId)
    if (timer) {
      clearTimeout(timer)
      this.connectRetryTimers.delete(credential.appId)
    }
    this.appsCache.set(credential.appId, credential)
    this.clients.set(
      credential.appId,
      new LarkRestClient({
        appId: credential.appId,
        appSecret: credential.appSecret,
        region: credential.region,
        ...(this.deps.domainOverride ? { baseUrl: this.deps.domainOverride } : {})
      })
    )
    this.bridge.startWatching()
    const started = await this.wsManager.connectApp({
      appId: credential.appId,
      appSecret: credential.appSecret,
      region: credential.region,
      domainOverride: this.deps.domainOverride
    })
    this.connectAttempts.delete(credential.appId)
    void this.bridge.drainReplies(credential.appId)
    return started
  }

  async disconnectApp(appId: string, options: { deleteCredentials?: boolean } = {}): Promise<void> {
    this.teardownAppMemory(appId)
    if (options.deleteCredentials) {
      await this.credentialStore.deleteApp(appId)
      this.stateStore.purgeApp(appId)
    }
  }

  /** Bot deletion hook: closes active sockets first and unconditionally in finally, even if credential deletion fails. */
  async forgetBot(botId: string): Promise<string[]> {
    const activeIds = [...this.appsCache.values()]
      .filter((entry) => entry.botId === botId)
      .map((entry) => entry.appId)
    for (const appId of activeIds) {
      this.teardownAppMemory(appId)
    }
    let storedIds: string[] = []
    try {
      storedIds = await this.credentialStore.deleteAppsForBot(botId)
    } finally {
      for (const appId of new Set([...activeIds, ...storedIds])) {
        this.teardownAppMemory(appId)
        this.stateStore.purgeApp(appId)
      }
    }
    return [...new Set([...activeIds, ...storedIds])]
  }

  getRestClient(appId: string): LarkRestClient | null {
    return this.clients.get(appId) ?? null
  }

  async listAppStates(botId?: string): Promise<LarkAppRuntimeState[]> {
    const stored = botId
      ? await this.credentialStore.getAppsForBot(botId)
      : await this.credentialStore.listApps()
    return stored.map(({ appSecret: _s, updatedAt: _u, ...meta }) => ({
      ...meta,
      wsState: this.wsManager.getConnectionState(meta.appId),
      wsHistory: this.wsManager.getConnectionHistory(meta.appId),
      apiErrors: this.clients.get(meta.appId)?.lastErrors() ?? []
    }))
  }

  private teardownAppMemory(appId: string): void {
    const timer = this.connectRetryTimers.get(appId)
    if (timer) {
      clearTimeout(timer)
      this.connectRetryTimers.delete(appId)
    }
    this.connectAttempts.delete(appId)
    this.wsManager.disconnectApp(appId)
    this.appsCache.delete(appId)
    this.clients.delete(appId)
    this.router.clearAppMemory(appId)
    this.bridge.clearApp(appId)
  }

  private scheduleConnectRetry(app: LarkAppCredential): void {
    const existing = this.connectRetryTimers.get(app.appId)
    if (existing) {
      clearTimeout(existing)
    }
    const attempt = this.connectAttempts.get(app.appId) ?? 0
    this.connectAttempts.set(app.appId, attempt + 1)
    const delayMs = Math.min(CONNECT_RETRY_MAX_MS, this.connectRetryBaseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.connectRetryTimers.delete(app.appId)
      if (this.started && this.isEnabled() && this.appsCache.has(app.appId)) {
        void this.connectApp(app).catch((error: unknown) => {
          console.warn('[lark] retry connect failed', { appId: app.appId, error })
          this.scheduleConnectRetry(app)
        })
      }
    }, delayMs)
    timer.unref?.()
    this.connectRetryTimers.set(app.appId, timer)
  }

  private pauseAll(): void {
    for (const timer of this.connectRetryTimers.values()) {
      clearTimeout(timer)
    }
    this.connectRetryTimers.clear()
    this.connectAttempts.clear()
    this.wsManager.disconnectAll()
    this.bridge.stopWatching()
    this.appsCache.clear()
    this.clients.clear()
  }
}
