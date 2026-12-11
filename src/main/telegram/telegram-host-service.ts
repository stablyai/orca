// Lazy host coordinator for Telegram: owns bots.enc, state.json, pollers, router, and bridge.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorTelegramBotStatus } from '../../shared/connector-bot-telegram-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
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
import { TelegramDiagnosticApiErrors, TelegramStartupPrivacyRunner } from './telegram-group-privacy'
import { TelegramPollerManager, type TelegramPollerDiagnosticsSnapshot } from './telegram-poller'
import { telegramOwnerEdit } from './telegram-link-record'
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
  private readonly apiErrors = new TelegramDiagnosticApiErrors()
  private readonly startupPrivacy = new TelegramStartupPrivacyRunner()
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
      saveFile: async (name, bytes) => {
        const attachments = getAgentSessionAttachmentStore()
        if (!attachments) {
          throw new Error('no attachment store')
        }
        return await attachments.storeFile(name, bytes)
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
        try {
          const d = await this.router.routeUpdate(cred, update)
          if (d.kind === 'message') {
            await this.bridge.dispatchInbound(d)
          } else if (d.kind === 'callback') {
            await this.bridge.handleCallback(d)
          } else if (d.kind === 'notice') {
            await this.clients
              .get(cred.telegramBotId)
              ?.sendMessage(d)
              .catch(() => undefined)
          }
        } catch (error) {
          const msg = redactTelegramTokenFromText(
            error instanceof Error ? error.message : String(error)
          )
          console.warn('[telegram-host] update handling failed:', msg)
          // Released and rethrown so the poller's bounded retry sees the update again.
          await this.router.release(cred.telegramBotId, update).catch(() => undefined)
          throw error
        }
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
    const activated: TelegramBotCredential[] = []
    for (const cred of saved) {
      // Token file is machine-wide: an unknown record may be another profile's, so skip it.
      if (known.has(cred.botId)) {
        this.activateCredential(cred)
        activated.push(cred)
      }
    }
    if (!this.started) {
      return
    }
    this.bridge.startWatching()
    void this.bridge.drainReplies()
    this.startupPrivacy.runForBots(
      activated.map((c) => c.telegramBotId),
      {
        getClient: (id) => this.clients.get(id),
        isActive: (id) => this.started && this.botsCache.has(id),
        onDisabled: async (id) => {
          if (this.botsCache.get(id)?.canReadAllGroupMessages !== true) {
            await this.updateBotMetadata(id, { canReadAllGroupMessages: true })
          }
        },
        onError: (id, err) => this.recordApiError(id, 'setMySettings', err)
      }
    )
  }

  stop(): void {
    this.started = false
    this.startupPrivacy.abortAll()
    this.bridge.stopWatching()
    this.poller.stopAll()
    this.clients.clear()
    for (const id of this.botsCache.keys()) {
      this.recentContext.clearBot(id)
    }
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

  async attachBot(cred: TelegramBotCredential): Promise<ConnectorTelegramBotStatus> {
    await this.stateStore.load()
    await this.credentialStore.saveBot(cred)
    this.activateCredential(cred)
    this.bridge.startWatching()
    this.deps.onStateChanged?.()
    return this.toStatus(cred)
  }

  async updateBotMetadata(
    telegramBotId: string,
    patch: Partial<Omit<TelegramBotCredential, 'telegramBotId' | 'botToken'>>
  ): Promise<TelegramBotCredential | null> {
    const updated = await this.credentialStore.updateBot(telegramBotId, patch)
    // A Disconnect that started meanwhile already dropped it from the cache; do not bring it back.
    if (updated && this.botsCache.has(telegramBotId)) {
      this.botsCache.set(telegramBotId, updated)
      this.deps.onStateChanged?.()
    }
    return updated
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
    this.startupPrivacy.abort(telegramBotId)
    this.apiErrors.delete(telegramBotId)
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
    if (!cred || !this.isEnabled()) {
      return false
    }
    this.poller.stopBot(telegramBotId)
    return this.startPoller(cred)
  }

  recordApiError(telegramBotId: string, method: string, error: unknown): void {
    this.apiErrors.record(telegramBotId, method, error, this.deps.now?.() ?? Date.now())
  }

  getClient = (id: string): TelegramBotApiClient | null => this.clients.get(id) ?? null
  getCredential = (id: string): TelegramBotCredential | null => this.botsCache.get(id) ?? null
  getPollerDiagnostics = (id: string): TelegramPollerDiagnosticsSnapshot | null =>
    this.apiErrors.merge(id, this.poller.getDiagnostics(id))
  listBotStatuses = (): ConnectorTelegramBotStatus[] =>
    [...this.botsCache.values()].map((c) => this.toStatus(c))
  repliesFilled = (): void => {
    void this.bridge.drainReplies()
  }
  deliverScheduledReply = (id: string, md: string): Promise<boolean> =>
    this.bridge.deliverScheduledReply(id, md)

  toStatus(c: TelegramBotCredential): ConnectorTelegramBotStatus {
    const d = this.poller.getDiagnostics(c.telegramBotId)
    return {
      telegramBotId: c.telegramBotId,
      botId: c.botId,
      botUsername: c.botUsername,
      botName: c.botName,
      ownerTelegramUserId: c.ownerUserId,
      ownerName: c.ownerName,
      ownerUsername: c.ownerUsername,
      canReadAllGroupMessages: c.canReadAllGroupMessages,
      canJoinGroups: c.canJoinGroups,
      hasTopicsEnabled: c.hasTopicsEnabled,
      pollState: d?.pollState ?? 'disconnected',
      lastError: d?.lastError
    }
  }
}
