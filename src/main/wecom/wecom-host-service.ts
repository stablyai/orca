// Host lifecycle coordinator for WeCom 智能机器人 over the long connection: one socket per WeCom bot.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bots/core/bot-record-schemas'
import { botWeComBots, type Bot } from '#shared/bot-types'
import {
  WECOM_CONNECT_ERRORS,
  type ConnectorWeComBotStatus,
  type WeComWsState
} from '#shared/connector-bot-wecom-contract'
import { connectorStateFolder } from '../bots/core/profile-state-root'
import { createLocalReplyBinding } from '../local-connectors/disconnect-replies'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { WeComBridge } from './wecom-bridge'
import {
  defaultWeComCredentialStorePath,
  WeComCredentialStore,
  type WeComBotCredential,
  type WeComBotCredentialInput
} from './wecom-credential-store'
import { WeComPairingCodes } from './wecom-pairing-codes'
import { WeComStateStore } from './wecom-state-store'
import { wecomConnectorOn } from './wecom-switch'
import { WeComWsManager, type WeComConnectOutcome } from './wecom-ws-manager'
import type { WeComWsClient, WeComWsClientOptions } from './wecom-ws-client'

export type WeComHostServiceDeps = {
  userDataPath: string
  getBots: () => Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  /** Changes a bot record; the owner claim and the link write go through it. */
  updateBot: (botId: string, updater: (saved: Bot) => Partial<Bot>) => Promise<unknown>
  onStateChanged?: () => void
  isEnabled?: () => boolean
  credentialStore?: WeComCredentialStore
  stateStore?: WeComStateStore
  now?: () => number
  failedRestartDelayMs?: number
  /** The socket address; a test points it at its fake server. */
  wsUrl?: string
  limits?: WeComWsClientOptions['limits']
}

export class WeComHostService {
  readonly credentialStore: WeComCredentialStore
  readonly stateStore: WeComStateStore
  readonly bridge: WeComBridge
  readonly wsManager: WeComWsManager
  private readonly pairingCodes: WeComPairingCodes
  private readonly isEnabled: () => boolean
  private readonly replies = createLocalReplyBinding('wecom')
  private readonly cache = new Map<string, WeComBotCredential>()
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(private readonly deps: WeComHostServiceDeps) {
    this.isEnabled = deps.isEnabled ?? wecomConnectorOn
    this.pairingCodes = new WeComPairingCodes(deps.now)
    this.credentialStore =
      deps.credentialStore ??
      new WeComCredentialStore(defaultWeComCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ??
      new WeComStateStore(join(connectorStateFolder('wecom', deps.userDataPath), 'state.json'))
    this.bridge = new WeComBridge(
      {
        seam: deps.seam,
        host: deps.host,
        stateStore: this.stateStore,
        getClient: (wecomBotId) => this.wsManager.getClient(wecomBotId),
        listConnectedBotIds: () => this.wsManager.connectedBotIds(),
        getBot: (wecomBotId) => this.linkOf(wecomBotId)?.bot ?? null,
        getInstallationId: (wecomBotId) => this.cache.get(wecomBotId)?.installationId,
        replyJournal: () => this.replies.journal(),
        now: deps.now
      },
      {
        stateStore: this.stateStore,
        getBot: (botId) => deps.getBots().find((b) => b.id === botId) ?? null,
        getLink: (wecomBotId) => this.linkOf(wecomBotId),
        pairOwner: (wecomBotId, userId, text) => this.pairOwner(wecomBotId, userId, text),
        now: deps.now
      }
    )
    this.wsManager = new WeComWsManager({
      url: deps.wsUrl,
      isEnabled: this.isEnabled,
      now: deps.now,
      limits: deps.limits,
      failedRestartDelayMs: deps.failedRestartDelayMs,
      onMessage: (wecomBotId, message) => void this.bridge.handleMessage(wecomBotId, message),
      onStateChange: (wecomBotId, state) => {
        if (state === 'connected') {
          void this.bridge.drainReplies(wecomBotId)
        }
        this.deps.onStateChanged?.()
      }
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
    if (this.closed) {
      return
    }
    // A headless host has no renderer watching the seam; replies need its events from the start.
    this.bridge.startWatching()
  }

  async stop(): Promise<void> {
    this.started = false
    this.closed = true
    this.wsManager.disconnectAll()
    this.bridge.stopWatching()
    this.cache.clear()
    this.replies.clear()
    await this.stateStore.close()
  }

  /** Wakes the outbox drainer after the shared journal fills WeCom reply rows. */
  repliesFilled(): void {
    if (this.isEnabled()) {
      void this.bridge.drainReplies()
    }
  }

  /** Subscribes with these values; nothing is saved until WeCom accepted them. */
  async connectBot(input: WeComBotCredentialInput): Promise<WeComConnectOutcome> {
    if (this.closed || !this.isEnabled()) {
      return { kind: 'unreachable', detail: 'wecom_off' }
    }
    const wecomBotId = input.wecomBotId
    const existing = this.cache.get(wecomBotId)
    // Saving the same Secret again keeps the live socket: a second subscribe would only replace it.
    if (
      existing?.secret === input.secret &&
      existing.botId === input.botId &&
      this.wsManager.getState(wecomBotId) === 'connected'
    ) {
      return { kind: 'connected' }
    }
    const credential: WeComBotCredential = {
      ...input,
      ownerWeComUserId: input.ownerWeComUserId ?? existing?.ownerWeComUserId,
      installationId: input.installationId ?? existing?.installationId ?? randomUUID(),
      updatedAt: input.updatedAt ?? new Date().toISOString()
    }
    this.cache.set(wecomBotId, credential)
    this.replies.bind(wecomBotId, credential.installationId)
    const outcome = await this.wsManager.connectBot({ wecomBotId, secret: input.secret })
    if (outcome.kind !== 'connected') {
      // A rejected replacement must not leave a working connection offline; never undo a newer setup.
      if (this.cache.get(wecomBotId) === credential) {
        if (existing) {
          this.cache.set(wecomBotId, existing)
          this.replies.bind(wecomBotId, existing.installationId)
          await this.wsManager.connectBot({ wecomBotId, secret: existing.secret })
        } else {
          this.cache.delete(wecomBotId)
        }
      }
    } else if (!credential.ownerWeComUserId) {
      this.pairingCodes.ensure(wecomBotId)
    }
    return outcome
  }

  /** Keeps the accepted values: sealed on disk, and linked on the bot record. */
  async saveBot(input: WeComBotCredentialInput): Promise<WeComBotCredential> {
    const cached = this.cache.get(input.wecomBotId)
    const previous = await this.credentialStore.getBot(input.wecomBotId)
    const links = this.deps.getBots().find((bot) => bot.id === input.botId)?.wecomBots ?? []
    // The record schema drops the whole array above this cap, so refuse before the socket is used.
    if (
      links.filter((link) => link.wecomBotId !== input.wecomBotId).length >=
      BOT_MAX_CONNECTOR_WORKSPACES
    ) {
      throw new Error(WECOM_CONNECT_ERRORS.tooManyLinks)
    }
    const saved = await this.credentialStore.saveBot({
      ...input,
      ...(cached?.installationId ? { installationId: cached.installationId } : {}),
      ...(cached?.ownerWeComUserId ? { ownerWeComUserId: cached.ownerWeComUserId } : {})
    })
    this.cache.set(saved.wecomBotId, saved)
    try {
      await this.deps.updateBot(saved.botId, (existing) => {
        const others = (existing.wecomBots ?? []).filter(
          (link) => link.wecomBotId !== saved.wecomBotId
        )
        // Asked as the edit is made: another setup may have committed its link since the early check.
        if (others.length >= BOT_MAX_CONNECTOR_WORKSPACES) {
          throw new Error(WECOM_CONNECT_ERRORS.tooManyLinks)
        }
        return {
          wecomBots: [
            ...others,
            {
              wecomBotId: saved.wecomBotId,
              ...(saved.ownerWeComUserId ? { ownerWeComUserId: saved.ownerWeComUserId } : {})
            }
          ]
        }
      })
    } catch (error) {
      await this.rollbackSave(saved.wecomBotId, previous, saved)
      throw error
    }
    this.deps.onStateChanged?.()
    return saved
  }

  /** A setup whose link never landed leaves no unlinked installation. */
  private async rollbackSave(
    wecomBotId: string,
    previous: WeComBotCredential | null,
    saved: WeComBotCredential
  ): Promise<void> {
    // Only this operation's own installation may be restored, and never after shutdown.
    if (this.closed || this.cache.get(wecomBotId) !== saved) {
      return
    }
    if (!previous) {
      await this.disconnectBot(wecomBotId, { deleteCredentials: true })
      return
    }
    await this.credentialStore.saveBot(previous).catch(() => undefined)
    if (this.closed || this.cache.get(wecomBotId) !== saved) {
      return
    }
    this.cache.set(wecomBotId, previous)
    this.replies.bind(wecomBotId, previous.installationId)
    await this.wsManager.connectBot({ wecomBotId, secret: previous.secret }).catch(() => undefined)
  }

  async disconnectBot(
    wecomBotId: string,
    options: { deleteCredentials?: boolean } = {}
  ): Promise<void> {
    this.bridge.clearBot(wecomBotId)
    await this.replies.runWithDiscard(wecomBotId, async () => {
      if (options.deleteCredentials) {
        await this.credentialStore.deleteBot(wecomBotId)
        this.stateStore.purgeBot(wecomBotId)
      }
    })
    this.wsManager.disconnect(wecomBotId)
    this.cache.delete(wecomBotId)
    this.pairingCodes.clear(wecomBotId)
    this.deps.onStateChanged?.()
  }

  async forgetBot(botId: string): Promise<string[]> {
    const active = [...this.cache.values()]
      .filter((c) => c.botId === botId)
      .map((c) => c.wecomBotId)
    const stored = await this.credentialStore.deleteBotsForBot(botId)
    for (const wecomBotId of new Set([...active, ...stored])) {
      await this.disconnectBot(wecomBotId, { deleteCredentials: true })
    }
    return [...new Set([...active, ...stored])]
  }

  /** Each WeCom bot's live state; the host knows no others. */
  listBotStates = async (botId?: string): Promise<ConnectorWeComBotStatus[]> => {
    const bots = this.deps.getBots()
    const linked: ConnectorWeComBotStatus[] = []
    for (const bot of bots) {
      if (botId && bot.id !== botId) {
        continue
      }
      for (const link of botWeComBots(bot)) {
        const wsState = this.wsManager.getState(link.wecomBotId)
        const failureReason = this.wsManager.getFailureReason(link.wecomBotId)
        const last = this.stateStore.getLastInboundMessageAt(link.wecomBotId)
        const detail = this.wsManager.getHistory(link.wecomBotId).at(-1)?.detail
        linked.push({
          wecomBotId: link.wecomBotId,
          botId: bot.id,
          ...(link.ownerWeComUserId ? { ownerWeComUserId: link.ownerWeComUserId } : {}),
          wsState,
          ...(failureReason ? { wsFailureReason: failureReason } : {}),
          ...(failureReason && detail ? { wsFailureDetail: detail } : {}),
          ...(wsState === 'connected' && !link.ownerWeComUserId
            ? { pairingCode: this.pairingCodes.ensure(link.wecomBotId) }
            : {}),
          ...(last !== undefined ? { lastInboundMessageAt: last } : {})
        })
      }
    }
    return linked
  }

  wsStateOf(wecomBotId: string): WeComWsState {
    return this.wsManager.getState(wecomBotId)
  }

  getClient(wecomBotId: string): WeComWsClient | null {
    return this.wsManager.getClient(wecomBotId)
  }

  private async syncSavedBots(): Promise<void> {
    if (this.closed) {
      return
    }
    if (!this.stateLoaded) {
      this.stateLoaded = true
      await this.stateStore.load()
    }
    if (this.closed) {
      return
    }
    const validBotIds = new Set(this.deps.getBots().map((b) => b.id))
    for (const credential of await this.credentialStore.listBots()) {
      if (this.closed) {
        return
      }
      if (validBotIds.has(credential.botId)) {
        this.cache.set(credential.wecomBotId, credential)
        this.replies.bind(credential.wecomBotId, credential.installationId)
        await this.wsManager.connectBot(credential)
      }
    }
  }

  private linkOf(wecomBotId: string): { bot: Bot; ownerWeComUserId: string | undefined } | null {
    for (const bot of this.deps.getBots()) {
      const link = botWeComBots(bot).find((entry) => entry.wecomBotId === wecomBotId)
      if (link) {
        return { bot, ownerWeComUserId: link.ownerWeComUserId }
      }
    }
    return null
  }

  private async pairOwner(wecomBotId: string, userId: string, text: string): Promise<boolean> {
    return (
      this.pairingCodes.consume(wecomBotId, userId, text) && this.claimOwner(wecomBotId, userId)
    )
  }

  private async claimOwner(wecomBotId: string, userId: string): Promise<boolean> {
    const linked = this.linkOf(wecomBotId)
    if (!linked) {
      return false
    }
    await this.deps.updateBot(linked.bot.id, (saved) => ({
      wecomBots: (saved.wecomBots ?? []).map((link) =>
        link.wecomBotId === wecomBotId ? { ...link, ownerWeComUserId: userId } : link
      )
    }))
    this.pairingCodes.clear(wecomBotId)
    await this.credentialStore
      .updateBot(wecomBotId, { ownerWeComUserId: userId })
      .catch(() => undefined)
    const cached = this.cache.get(wecomBotId)
    if (cached) {
      this.cache.set(wecomBotId, { ...cached, ownerWeComUserId: userId })
    }
    return true
  }
}
