// Lazy host coordinator for Telegram: owns bots.enc, state.json, pollers, router, and bridge.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_TELEGRAM_OFF,
  type ConnectorTelegramBotStatus
} from '../../shared/connector-bot-telegram-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { redactTelegramTokenFromText, type TelegramUser } from './telegram-api-types'
import { displayNameOf } from './telegram-addressing'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { TelegramClaimCodes } from './telegram-claim-codes'
import {
  defaultTelegramCredentialStorePath,
  TelegramCredentialStore,
  type TelegramBotCredential
} from './telegram-credential-store'
import { dispatchTelegramHostUpdate, TelegramBotSettingsQueue } from './telegram-bot-settings'
import { TelegramPollerManager, type TelegramPollerDiagnosticsSnapshot } from './telegram-poller'
import { telegramOwnerEdit, toTelegramBotStatus } from './telegram-link-record'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import type { UpdateBotFn } from './telegram-setup-service'
import { defaultTelegramStatePath, TelegramStateStore } from './telegram-state-store'
import { telegramConnectorOn } from './telegram-switch'

export type TelegramHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: TelegramCredentialStore
  stateStore?: TelegramStateStore
  isEnabled?: () => boolean
  apiBaseUrl?: string
  fetchFn?: typeof fetch
  now?: () => number
  /** Writes the bot record; a claimed owner is saved on its Telegram link. */
  updateBot?: UpdateBotFn
  onStateChanged?: () => void
}

export class TelegramHostService {
  readonly credentialStore: TelegramCredentialStore
  readonly stateStore: TelegramStateStore
  readonly recentContext = new TelegramRecentContext()
  readonly poller: TelegramPollerManager
  readonly router: TelegramRouter
  readonly bridge: TelegramBridge
  readonly claimCodes: TelegramClaimCodes
  private readonly isEnabled: () => boolean
  private readonly botsCache = new Map<string, TelegramBotCredential>()
  private readonly clients = new Map<string, TelegramBotApiClient>()
  private readonly settingsCoordinator = new TelegramBotSettingsQueue()
  private started = false

  constructor(private readonly deps: TelegramHostServiceDeps) {
    this.isEnabled = deps.isEnabled ?? telegramConnectorOn
    this.claimCodes = new TelegramClaimCodes(deps.now)
    this.credentialStore =
      deps.credentialStore ??
      new TelegramCredentialStore(defaultTelegramCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new TelegramStateStore(defaultTelegramStatePath(deps.userDataPath))
    const findBot = (botId: string) => deps.getBots().find((b) => b.id === botId) ?? null
    this.bridge = new TelegramBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (id) => this.clients.get(id) ?? null,
      listConnectedBotIds: () => [...this.clients.keys()],
      getBotForTelegramId: (id) => {
        const cred = this.botsCache.get(id)
        return cred ? findBot(cred.botId) : null
      },
      replyJournal:
        deps.replyJournal ??
        (() => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null),
      now: deps.now
    })
    this.router = new TelegramRouter({
      stateStore: this.stateStore,
      recentContext: this.recentContext,
      getBot: findBot,
      claimOwner: (id, from, text) => this.claimOwner(id, from, text),
      now: deps.now
    })
    this.poller = new TelegramPollerManager({
      stateStore: this.stateStore,
      fetchFn: deps.fetchFn,
      allowWhenSwitchOff: Boolean(deps.isEnabled && deps.isEnabled !== telegramConnectorOn),
      onStateChange: () => deps.onStateChanged?.(),
      onUpdate: async (target, update) => {
        const cred = this.botsCache.get(target.telegramBotId)
        if (!cred) {
          return
        }
        await dispatchTelegramHostUpdate({
          cred,
          update,
          router: this.router,
          bridge: this.bridge,
          sendNotice: (d) =>
            this.clients
              .get(cred.telegramBotId)
              ?.sendMessage(d)
              .then(
                () => true,
                () => false
              )
        })
      }
    })
  }

  async start(): Promise<void> {
    if (this.started || !this.isEnabled()) {
      return
    }
    this.started = true
    await this.stateStore.load()
    if (!this.started) {
      return
    }
    const saved = await this.credentialStore.listBots()
    if (!this.started) {
      return
    }
    const known = new Set(this.deps.getBots().map((b) => b.id))
    for (const cred of saved) {
      // Token file is machine-wide: an unknown record may be another profile's, so skip it.
      if (known.has(cred.botId)) {
        this.activateCredential(cred)
        if (cred.canReadAllGroupMessages !== true) {
          this.disableGroupPrivacy(cred.telegramBotId)
        }
      }
    }
    if (!this.started) {
      return
    }
    this.bridge.startWatching()
    void this.bridge.drainReplies()
  }

  stop(): void {
    this.started = false
    this.bridge.stopWatching()
    this.poller.stopAll()
    this.clients.clear()
    for (const id of this.botsCache.keys()) {
      this.recentContext.clearBot(id)
    }
  }

  disableGroupPrivacy(telegramBotId: string): void {
    this.settingsCoordinator.disableGroupPrivacy(
      {
        getClient: this.getClient,
        getCredential: this.getCredential,
        updateBotMetadata: this.updateBotMetadata.bind(this),
        poller: this.poller,
        isStarted: () => this.started
      },
      telegramBotId
    )
  }

  private startPoller(c: TelegramBotCredential): boolean {
    return this.poller.startBot({
      telegramBotId: c.telegramBotId,
      botId: c.botId,
      botToken: c.botToken,
      botUsername: c.botUsername,
      apiBaseUrl: this.deps.apiBaseUrl
    })
  }

  private activateCredential(c: TelegramBotCredential): void {
    this.botsCache.set(c.telegramBotId, c)
    this.clients.set(
      c.telegramBotId,
      new TelegramBotApiClient({
        token: c.botToken,
        apiBaseUrl: this.deps.apiBaseUrl,
        fetchFn: this.deps.fetchFn
      })
    )
    if (this.started && this.isEnabled()) {
      this.startPoller(c)
    }
  }

  private isLive(): boolean {
    return this.started && this.isEnabled()
  }

  getLinkGeneration(telegramBotId: string): number {
    return this.settingsCoordinator.getGeneration(telegramBotId)
  }

  enqueueBotSettings<T>(telegramBotId: string, fn: () => Promise<T>): Promise<T> {
    return this.settingsCoordinator.enqueue(telegramBotId, fn)
  }

  async attachBot(cred: TelegramBotCredential): Promise<ConnectorTelegramBotStatus> {
    if (!this.isLive()) {
      throw new Error(BOT_TELEGRAM_OFF)
    }
    this.settingsCoordinator.bumpGeneration(cred.telegramBotId)
    await this.stateStore.load()
    if (!this.isLive()) {
      throw new Error(BOT_TELEGRAM_OFF)
    }
    const existed = this.botsCache.has(cred.telegramBotId)
    await this.credentialStore.saveBot(cred)
    if (!this.isLive()) {
      if (!existed) {
        await this.credentialStore.deleteBot(cred.telegramBotId).catch(() => undefined)
      }
      throw new Error(BOT_TELEGRAM_OFF)
    }
    this.activateCredential(cred)
    this.bridge.startWatching()
    this.deps.onStateChanged?.()
    return this.toStatus(cred)
  }

  async updateBotMetadata(
    telegramBotId: string,
    patch: Partial<Omit<TelegramBotCredential, 'telegramBotId' | 'botToken'>>,
    opts?: { expectedGeneration?: number }
  ): Promise<TelegramBotCredential | null> {
    const matchesLink = (): boolean =>
      this.botsCache.has(telegramBotId) &&
      (opts?.expectedGeneration === undefined ||
        this.getLinkGeneration(telegramBotId) === opts.expectedGeneration)
    if (!matchesLink()) {
      return null
    }
    const updated = await this.credentialStore.updateBot(telegramBotId, patch)
    // A Disconnect or Reconnect that started meanwhile changed the link; do not bring it back or overwrite it.
    if (updated && matchesLink()) {
      this.botsCache.set(telegramBotId, updated)
      this.deps.onStateChanged?.()
      return updated
    }
    return null
  }

  /** The first DM with the current pair code makes its sender the owner, here and on the record. */
  private async claimOwner(telegramBotId: string, from: TelegramUser, text: string) {
    const cred = this.botsCache.get(telegramBotId)
    if (!cred || cred.ownerUserId || this.claimCodes.check(telegramBotId, text) !== 'match') {
      return false
    }
    const owner = {
      ownerUserId: String(from.id),
      ownerName: displayNameOf(from),
      ...(from.username ? { ownerUsername: from.username } : {})
    }
    // The record first: if it cannot be written the bot stays unclaimed, and the dialog shows a new code.
    try {
      await this.deps.updateBot?.(cred.botId, (saved) =>
        telegramOwnerEdit(saved, telegramBotId, owner)
      )
    } catch (error) {
      console.warn(
        '[telegram-host] could not save the bot owner:',
        redactTelegramTokenFromText(String(error))
      )
      return false
    }
    return Boolean(await this.updateBotMetadata(telegramBotId, owner))
  }

  async detachBot(telegramBotId: string): Promise<void> {
    this.settingsCoordinator.bumpGeneration(telegramBotId)
    this.claimCodes.clear(telegramBotId)
    this.bridge.clearBot(telegramBotId)
    this.clients.delete(telegramBotId)
    this.botsCache.delete(telegramBotId)
    this.recentContext.clearBot(telegramBotId)
    await this.poller.stopBot(telegramBotId) // else a running handler rewrites purged state
    await this.credentialStore.deleteBot(telegramBotId)
    await this.stateStore.purgeBot(telegramBotId).catch(() => {})
    this.deps.onStateChanged?.()
  }

  async forgetBot(botId: string): Promise<void> {
    for (const c of [...this.botsCache.values()].filter((e) => e.botId === botId)) {
      await this.detachBot(c.telegramBotId)
    }
    await this.credentialStore.deleteBotsForBot(botId).catch(() => {})
  }

  retryPoller(telegramBotId: string): boolean {
    const cred = this.botsCache.get(telegramBotId)
    if (!cred || !this.isLive()) {
      return false
    }
    this.poller.stopBot(telegramBotId)
    return this.startPoller(cred)
  }

  getClient = (id: string): TelegramBotApiClient | null => this.clients.get(id) ?? null
  getCredential = (id: string): TelegramBotCredential | null => this.botsCache.get(id) ?? null
  getPollerDiagnostics = (id: string): TelegramPollerDiagnosticsSnapshot | null =>
    this.poller.getDiagnostics(id)
  listBotStatuses = (): ConnectorTelegramBotStatus[] =>
    [...this.botsCache.values()].map((c) => this.toStatus(c))
  repliesFilled = (): void => {
    void this.bridge.drainReplies()
  }
  deliverScheduledReply = (id: string, md: string): Promise<boolean> =>
    this.bridge.deliverScheduledReply(id, md)
  toStatus = (c: TelegramBotCredential): ConnectorTelegramBotStatus =>
    toTelegramBotStatus(c, this.poller.getDiagnostics(c.telegramBotId))
}
