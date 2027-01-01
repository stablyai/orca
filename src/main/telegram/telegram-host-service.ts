// Lazy host coordinator for Telegram: owns bots.enc, state.json, pollers, router, and bridge.
import type { Bot } from '#shared/bot-types'
import {
  BOT_TELEGRAM_OFF,
  type ConnectorTelegramBotStatus
} from '#shared/connector-bot-telegram-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { localItemCards } from '../bots/items/bot-item-local-cards'
import { createLocalReplyBinding } from '../local-connectors/disconnect-replies'
import type { LocalMessageTriggers } from '../local-connectors/message-triggers'
import { redactTelegramTokenFromText, type TelegramUser } from './telegram-api-types'
import {
  displayNameOf,
  resolveTelegramOwnerPlace,
  telegramReplyAccount
} from './telegram-addressing'
import type { TelegramRouteDecision } from './telegram-addressing'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { ClaimCodes } from '../local-connectors/claim-codes'
import {
  defaultTelegramCredentialStorePath,
  TelegramCredentialStore,
  type TelegramBotCredential
} from './telegram-credential-store'
import { applyTelegramDefaultSettings } from './telegram-group-privacy'
import { claimTelegramUpdate, unclaimedTelegramUpdate } from './telegram-message-claims'
import { startTelegramMessageRuns, type TelegramUnaskedMessage } from './telegram-message-triggers'
import { TelegramPollerManager } from './telegram-poller'
import { telegramOwnerEdit, toTelegramBotStatus } from './telegram-link-record'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import type { UpdateBotFn } from './telegram-setup-service'
import { defaultTelegramStatePath, TelegramStateStore } from './telegram-state-store'
import type { MovingAway } from '../bots/move/bot-move-intake'
import { abortableDelay } from './telegram-abortable-delay'
import { telegramConnectorOn } from './telegram-switch'

export type TelegramHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  movingAway?: MovingAway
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
  /** Starts this host's automations on group messages. */
  messageTriggers?: LocalMessageTriggers
}

export class TelegramHostService {
  readonly credentialStore: TelegramCredentialStore
  readonly stateStore: TelegramStateStore
  readonly recentContext = new TelegramRecentContext()
  readonly poller: TelegramPollerManager
  readonly router: TelegramRouter
  readonly bridge: TelegramBridge
  readonly claimCodes: ClaimCodes
  private readonly isEnabled: () => boolean
  private readonly replies = createLocalReplyBinding('telegram', () => this.deps.replyJournal)
  private readonly botsCache = new Map<string, TelegramBotCredential>()
  private readonly clients = new Map<string, TelegramBotApiClient>()
  private readonly retries = new Map<string, { id: number; d: TelegramRouteDecision }>()
  private started = false

  constructor(private readonly deps: TelegramHostServiceDeps) {
    this.isEnabled = deps.isEnabled ?? telegramConnectorOn
    this.claimCodes = new ClaimCodes(deps.now)
    this.credentialStore =
      deps.credentialStore ??
      new TelegramCredentialStore(defaultTelegramCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new TelegramStateStore(defaultTelegramStatePath(deps.userDataPath))
    const findBot = (botId: string) => {
      const bot = deps.getBots().find((b) => b.id === botId)
      return bot ? this.stateStore.withGroupsNow(bot) : null
    }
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
      getInstallationId: (id) => this.botsCache.get(id)?.installationId,
      replyJournal: this.replies.journal,
      now: deps.now
    })
    this.router = new TelegramRouter({
      stateStore: this.stateStore,
      recentContext: this.recentContext,
      getBot: findBot,
      claimOwner: (id, from, text) => this.claimOwner(id, from, text),
      onUnaskedMessage: (heard) => this.startMessageRuns(heard),
      hasChat: (externalId) => this.hasChat(externalId),
      answeredByTyping: (routed) => this.bridge.answeredByTyping(routed),
      now: deps.now
    })
    this.poller = new TelegramPollerManager({
      stateStore: this.stateStore,
      fetchFn: deps.fetchFn,
      allowWhenSwitchOff: Boolean(deps.isEnabled && deps.isEnabled !== telegramConnectorOn),
      onStateChange: (id, state) => {
        if (state === 'connected') {
          localItemCards()?.connected(telegramReplyAccount(id))
        } else if (state === 'disconnected') {
          localItemCards()?.disconnected(telegramReplyAccount(id))
        }
        deps.onStateChanged?.()
      },
      onUpdate: async ({ telegramBotId }, received, signal) => {
        const cred = this.botsCache.get(telegramBotId)
        // Not confirmed while its bot is being moved: where that went, the other computer reads it.
        while (cred && !signal.aborted && this.deps.movingAway?.(cred.botId) === 'leaving') {
          await abortableDelay(500, signal)
        }
        if (cred && this.deps.movingAway?.(cred.botId) === 'gone') {
          this.leaveBot(cred.botId)
        }
        if (signal.aborted) {
          return
        }
        const update = await unclaimedTelegramUpdate(this.stateStore, telegramBotId, received)
        if (!cred || !update) {
          return
        }
        let d: TelegramRouteDecision | undefined
        try {
          const cached = this.retries.get(cred.telegramBotId)
          if (cached?.id === update.update_id) {
            d = cached.d
            // The failed attempt released it, and a restart may repeat this update.
            await claimTelegramUpdate(this.stateStore, telegramBotId, update, deps.now?.())
          } else {
            d = await this.router.routeUpdate(cred, update)
            this.nameTopic(d)
          }
          this.retries.delete(cred.telegramBotId)
          if (d.kind === 'message') {
            await this.bridge.dispatchInbound(d, signal)
          } else if (d.kind === 'callback') {
            await this.bridge.handleCallback(d)
          } else if (d.kind === 'notice') {
            const client = this.clients.get(cred.telegramBotId)
            if (!(await client?.sendMessage(d).catch(() => null))) {
              d.unsent?.()
            }
          }
          if (d.kind !== 'ignore' && signal.aborted) {
            await this.router.release(cred.telegramBotId, update).catch(() => undefined)
          }
        } catch (error) {
          if (!signal.aborted) {
            if (d && d.kind !== 'ignore') {
              this.retries.set(cred.telegramBotId, { id: update.update_id, d })
            }
            this.warnUpdateError(error)
          }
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
    const saved = this.started ? await this.credentialStore.listBots() : []
    if (!this.started) {
      return
    }
    const known = new Set(this.deps.getBots().map((b) => b.id))
    for (const cred of saved) {
      // Token file is machine-wide: an unknown record may be another profile's, so skip it.
      if (known.has(cred.botId)) {
        this.activateCredential(cred)
        if (cred.canReadAllGroupMessages !== true) {
          this.applyDefaultSettings(cred.telegramBotId, false)
        }
      }
    }
    this.bridge.startWatching()
    void this.bridge.drainReplies()
  }

  stop(): void {
    this.started = false
    this.bridge.stopWatching()
    void this.poller.stopAll().finally(() => void this.stateStore.flush().catch(() => undefined))
    ;[this.clients, this.retries].forEach((m) => m.clear())
    this.replies.clear()
    for (const id of this.botsCache.keys()) {
      this.recentContext.clearBot(id)
    }
  }

  applyDefaultSettings(telegramBotId: string, includePrivateTopics = false): void {
    const client = this.clients.get(telegramBotId)
    if (!client || !this.started) {
      return
    }
    const isActive = () =>
      this.started &&
      this.clients.get(telegramBotId) === client &&
      this.botsCache.has(telegramBotId)
    applyTelegramDefaultSettings({
      client,
      includePrivateTopics,
      isActive,
      getCurrent: () => this.botsCache.get(telegramBotId),
      updateMetadata: (patch) => this.updateBotMetadata(telegramBotId, patch),
      recordError: (err) => this.poller.recordApiError(telegramBotId, err)
    })
  }

  private hasChat = (externalId: string): boolean =>
    Boolean(this.deps.seam()?.linkedChat({ source: 'telegram', externalId }))

  /** Never awaited: the answer doesn't depend on it. */
  private nameTopic(d: TelegramRouteDecision): void {
    if (d.kind === 'message' && d.topicName && d.target.threadId) {
      const { telegramBotId, chatId, threadId } = d.target
      void this.clients
        .get(telegramBotId)
        ?.editForumTopic({ chatId, messageThreadId: threadId, name: d.topicName })
        .catch((error: unknown) => console.warn('[telegram] topic not named', error))
    }
  }

  private async startMessageRuns(heard: TelegramUnaskedMessage): Promise<void> {
    const client = this.clients.get(heard.botRef.telegramBotId)
    const { messageTriggers: triggers, now = Date.now } = this.deps
    if (client && triggers) {
      const { stateStore, hasChat } = this
      await startTelegramMessageRuns({ triggers, client, stateStore, hasChat, now }, heard)
    }
  }

  private warnUpdateError = (e: unknown): void =>
    console.warn(
      '[telegram-host] update handling failed:',
      redactTelegramTokenFromText(String(e instanceof Error ? e.message : e))
    )

  private startPoller = (c: TelegramBotCredential): boolean =>
    this.poller.startBot({ ...c, apiBaseUrl: this.deps.apiBaseUrl })

  private activateCredential(c: TelegramBotCredential): void {
    this.botsCache.set(c.telegramBotId, c)
    this.replies.bind(c.telegramBotId, c.installationId)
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

  private isLive = (): boolean => this.started && this.isEnabled()

  async attachBot(cred: TelegramBotCredential): Promise<ConnectorTelegramBotStatus> {
    if (!this.isLive()) {
      throw new Error(BOT_TELEGRAM_OFF)
    }
    await this.stateStore.load()
    if (!this.isLive()) {
      throw new Error(BOT_TELEGRAM_OFF)
    }
    const existed = this.botsCache.has(cred.telegramBotId)
    const saved = await this.credentialStore.saveBot(cred)
    if (!this.isLive()) {
      if (!existed) {
        await this.credentialStore.deleteBot(cred.telegramBotId).catch(() => undefined)
      }
      throw new Error(BOT_TELEGRAM_OFF)
    }
    this.activateCredential(saved)
    this.bridge.startWatching()
    // A drain that began on the replaced client stops without sending.
    void this.bridge.drainReplies(saved.telegramBotId)
    this.deps.onStateChanged?.()
    return this.toStatus(saved)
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
    this.claimCodes.clear(telegramBotId)
    this.bridge.clearBot(telegramBotId)
    ;[this.clients, this.retries, this.botsCache].forEach((m) => m.delete(telegramBotId))
    this.recentContext.clearBot(telegramBotId)
    await this.replies.runWithDiscard(telegramBotId, async () => {
      await this.poller.stopBot(telegramBotId) // else a running handler rewrites purged state
      await this.credentialStore.deleteBot(telegramBotId)
      await this.stateStore.purgeBot(telegramBotId).catch(() => {})
    })
    this.deps.onStateChanged?.()
  }

  /** The bot went to another computer: nothing is read from its chats here any more. */
  leaveBot(botId: string): void {
    for (const { telegramBotId, botId: owner } of this.botsCache.values()) {
      if (owner === botId) {
        void this.poller.stopBot(telegramBotId)
        ;[this.clients, this.retries, this.botsCache].forEach((m) => m.delete(telegramBotId))
      }
    }
  }

  async forgetBot(botId: string): Promise<void> {
    const active = [...this.botsCache.values()].filter((e) => e.botId === botId)
    await Promise.all(active.map((c) => this.detachBot(c.telegramBotId)))
    const ids = await this.credentialStore.deleteBotsForBot(botId).catch(() => [])
    await Promise.all(ids.map((id) => this.replies.discard(id, null)))
  }

  retryPoller(telegramBotId: string): boolean {
    const cred = this.botsCache.get(telegramBotId)
    if (!cred || !this.isLive()) {
      return false
    }
    void this.poller.stopBot(telegramBotId)
    return this.startPoller(cred)
  }

  getClient = (id: string) => this.clients.get(id) ?? null
  getCredential = (id: string) => this.botsCache.get(id) ?? null
  getPollerDiagnostics = (id: string) => this.poller.getDiagnostics(id)
  listBotStatuses = () => [...this.botsCache.values()].map((c) => this.toStatus(c))
  repliesFilled = (): void => void this.bridge.drainReplies()
  ownerPlace = (botId: string) =>
    this.isEnabled()
      ? resolveTelegramOwnerPlace(this.botsCache, this.credentialStore, this.stateStore, botId)
      : Promise.resolve(null)
  toStatus = (c: TelegramBotCredential) =>
    toTelegramBotStatus(c, this.poller.getDiagnostics(c.telegramBotId))
}
