// Host lifecycle coordinator for DingTalk: runs on Desktop and paired orca serve / orcad.
import { join } from 'node:path'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DingTalkBridge } from './dingtalk-bridge'
import {
  defaultDingTalkCredentialStorePath,
  DingTalkCredentialStore,
  type DingTalkAppCredential
} from './dingtalk-credential-store'
import type { DingTalkInboundMessage } from './dingtalk-message-text'
import { DingTalkRestClient } from './dingtalk-rest-client'
import { completeDingTalkOwnerPairing, sendDingTalkNotice } from './dingtalk-notices'
import { DingTalkRouter } from './dingtalk-router'
import { DingTalkStateStore } from './dingtalk-state-store'
import { DingTalkStreamManager } from './dingtalk-stream-manager'
import type {
  DingTalkAppRuntimeState,
  DingTalkHostServiceDeps
} from './dingtalk-host-service-types'
import { dingtalkConnectorOn } from './dingtalk-switch'

const CONNECT_RETRY_BASE_MS = 1_000
const CONNECT_RETRY_MAX_MS = 60_000

export type {
  DingTalkAppRuntimeState,
  DingTalkHostServiceDeps
} from './dingtalk-host-service-types'

export class DingTalkHostService {
  readonly credentialStore: DingTalkCredentialStore
  readonly stateStore: DingTalkStateStore
  readonly streamManager: DingTalkStreamManager
  readonly router: DingTalkRouter
  readonly bridge: DingTalkBridge
  private readonly deps: DingTalkHostServiceDeps
  private readonly isEnabled: () => boolean
  private readonly now: () => number
  private readonly apps = new Map<string, DingTalkAppCredential>()
  private readonly clients = new Map<string, DingTalkRestClient>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly attempts = new Map<string, number>()
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(deps: DingTalkHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? dingtalkConnectorOn
    this.now = deps.now ?? Date.now
    this.credentialStore =
      deps.credentialStore ??
      new DingTalkCredentialStore(defaultDingTalkCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new DingTalkStateStore(join(deps.userDataPath, 'dingtalk-state.json'))
    this.bridge = new DingTalkBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: this.getRestClient,
      getApp: (clientId) => this.apps.get(clientId) ?? null,
      listConnectedClientIds: () => [...this.clients.keys()],
      getBotName: (clientId) => this.botName(clientId),
      getRouter: () => this.router,
      replyJournal:
        deps.replyJournal ??
        (() => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null),
      now: deps.now,
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      outboxRetryBaseMs: deps.outboxRetryBaseMs
    })
    this.router = new DingTalkRouter({
      stateStore: this.stateStore,
      getApp: (clientId) => this.apps.get(clientId) ?? null,
      getBot: (botId) => this.deps.getBots().find((b) => b.id === botId) ?? null,
      onAuthorizedMessage: (routed) =>
        this.bridge.dispatchInbound(routed, (text) =>
          this.notice(routed.app, routed.message, text)
        ),
      sendNotice: (app, message, text) => this.notice(app, message, text),
      onOwnerPaired: (app, message) =>
        completeDingTalkOwnerPairing(this, app, message, this.deps.onOwnerPaired),
      onStopRequested: (clientId, externalId) =>
        this.bridge.cancelConversation(clientId, externalId),
      onPromptAnswer: (prompt, optionId) => this.bridge.answerPrompt(prompt, optionId),
      now: deps.now
    })
    this.streamManager = new DingTalkStreamManager({
      stateStore: this.stateStore,
      isEnabled: this.isEnabled,
      now: deps.now,
      failedRestartDelayMs: deps.failedRestartDelayMs,
      onMessage: (message) => this.router.handleMessage(message),
      onStateChange: (clientId, state) => {
        if (state === 'connected') {
          void this.bridge.drainReplies(clientId)
        }
        this.deps.onStateChanged?.()
      }
    })
  }

  getRestClient = (clientId: string): DingTalkRestClient | null =>
    this.clients.get(clientId) ?? null

  get apiBaseUrl(): string | undefined {
    return this.deps.apiBaseUrl
  }

  private botName(clientId: string): string {
    const app = this.apps.get(clientId)
    return this.deps.getBots().find((b) => b.id === app?.botId)?.name ?? app?.robotName ?? 'Orca'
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
    this.retryTimers.forEach((timer) => clearTimeout(timer))
    this.retryTimers.clear()
    this.attempts.clear()
    this.streamManager.disconnectAll()
    this.bridge.stopWatching()
    this.apps.clear()
    this.clients.clear()
    if (!this.closed) {
      this.closed = true
      this.stateStore.close()
    }
  }

  /** Wakes the outbox drainer after the shared journal fills DingTalk reply rows. */
  repliesFilled(): void {
    if (this.isEnabled()) {
      void this.bridge.drainReplies()
    }
  }

  async syncSavedApps(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    if (!this.stateLoaded) {
      this.stateLoaded = true
      await this.stateStore.load()
    }
    const validBotIds = new Set(this.deps.getBots().map((b) => b.id))
    for (const app of await this.credentialStore.listApps()) {
      if (validBotIds.has(app.botId)) {
        await this.connectAppWithRetry(app)
      }
    }
  }

  async connectAppWithRetry(credential: DingTalkAppCredential): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    try {
      return await this.connectApp(credential)
    } catch {
      console.warn('[dingtalk] failed to connect robot; scheduling retry')
      this.scheduleRetry(credential)
      return false
    }
  }

  async connectApp(credential: DingTalkAppCredential): Promise<boolean> {
    if (this.closed || !this.isEnabled()) {
      return false
    }
    const { clientId, clientSecret } = credential
    clearTimeout(this.retryTimers.get(clientId))
    this.retryTimers.delete(clientId)
    this.apps.set(clientId, credential)
    if (!credential.ownerStaffId) {
      this.router.ensurePairingCode(clientId)
    }
    const baseUrl = this.deps.apiBaseUrl
    this.clients.set(
      clientId,
      new DingTalkRestClient({ clientId, clientSecret, ...(baseUrl ? { baseUrl } : {}) })
    )
    this.bridge.startWatching()
    const started = this.streamManager.connectApp({
      clientId,
      clientSecret,
      ...(credential.robotName ? { robotName: credential.robotName } : {}),
      ...(baseUrl ? { baseUrl } : {})
    })
    this.attempts.delete(clientId)
    void this.bridge.drainReplies(clientId)
    return started
  }

  async disconnectApp(
    clientId: string,
    options: { deleteCredentials?: boolean } = {}
  ): Promise<void> {
    this.teardown(clientId)
    if (options.deleteCredentials) {
      await this.credentialStore.deleteApp(clientId)
      this.stateStore.purgeClient(clientId)
    }
    this.deps.onStateChanged?.()
  }

  async forgetBot(botId: string): Promise<string[]> {
    const active = [...this.apps.values()].flatMap((a) => (a.botId === botId ? [a.clientId] : []))
    active.forEach((id) => this.teardown(id))
    let stored: string[] = []
    try {
      stored = await this.credentialStore.deleteAppsForBot(botId)
    } finally {
      for (const id of new Set([...active, ...stored])) {
        this.teardown(id)
        this.stateStore.purgeClient(id)
      }
      this.deps.onStateChanged?.()
    }
    return [...new Set([...active, ...stored])]
  }

  async updateAppMetadata(
    clientId: string,
    patch: Partial<Omit<DingTalkAppCredential, 'clientId' | 'clientSecret' | 'installationId'>>,
    expected?: (existing: DingTalkAppCredential) => boolean
  ): Promise<DingTalkAppCredential | null> {
    const updated = await this.credentialStore.updateApp(clientId, patch, expected)
    if (updated) {
      const cached = this.apps.get(clientId)
      if (cached && (!expected || expected(cached))) {
        this.apps.set(clientId, updated)
      }
      this.deps.onStateChanged?.()
    }
    return updated
  }

  async listAppStates(botId?: string): Promise<DingTalkAppRuntimeState[]> {
    const stored = botId
      ? await this.credentialStore.getAppsForBot(botId)
      : await this.credentialStore.listApps()
    return stored.map(({ clientSecret: _s, updatedAt: _u, installationId: _i, ...meta }) => {
      const streamState = this.streamManager.getConnectionState(meta.clientId)
      const reason =
        streamState === 'failed' ? this.streamManager.getFailureReason(meta.clientId) : undefined
      const last = this.stateStore.getLastInboundMessageAt(meta.clientId)
      return {
        ...meta,
        streamState,
        ...(reason ? { streamFailureReason: reason } : {}),
        streamHistory: this.streamManager.getConnectionHistory(meta.clientId),
        apiErrors: this.clients.get(meta.clientId)?.lastErrors() ?? [],
        ...(!meta.ownerStaffId
          ? { pairingCode: this.router.ensurePairingCode(meta.clientId) }
          : {}),
        ...(last !== undefined ? { lastInboundMessageAt: last } : {})
      }
    })
  }

  notice(app: DingTalkAppCredential, message: DingTalkInboundMessage, text: string): Promise<void> {
    return sendDingTalkNotice(this.clients.get(app.clientId), message, text, this.now())
  }

  private teardown(clientId: string): void {
    clearTimeout(this.retryTimers.get(clientId))
    this.retryTimers.delete(clientId)
    this.attempts.delete(clientId)
    this.streamManager.disconnectApp(clientId)
    this.apps.delete(clientId)
    this.clients.delete(clientId)
    this.router.clearAppMemory(clientId)
    this.bridge.clearApp(clientId)
  }

  private scheduleRetry(app: DingTalkAppCredential): void {
    clearTimeout(this.retryTimers.get(app.clientId))
    const attempt = this.attempts.get(app.clientId) ?? 0
    this.attempts.set(app.clientId, attempt + 1)
    const delay = Math.min(
      CONNECT_RETRY_MAX_MS,
      (this.deps.connectRetryBaseMs ?? CONNECT_RETRY_BASE_MS) * 2 ** attempt
    )
    const timer = setTimeout(() => {
      this.retryTimers.delete(app.clientId)
      if (this.started && this.isEnabled() && this.apps.has(app.clientId)) {
        void this.connectAppWithRetry(app)
      }
    }, delay)
    timer.unref?.()
    this.retryTimers.set(app.clientId, timer)
  }
}
