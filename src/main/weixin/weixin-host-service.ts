// The single host for personal Weixin accounts: one poller each, bind scans, owner confirmation, replies.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_WEIXIN_OFF,
  type ConnectorWeixinAccountStatus,
  type ConnectorWeixinLoginStatus
} from '../../shared/connector-bot-weixin-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { weixinAccountStatus } from './weixin-account-status'
import {
  attachWeixinLoginAccount,
  confirmWeixinOwner,
  detachWeixinAccount,
  forgetWeixinBot,
  type WeixinAccountDeps,
  type WeixinUpdateBotFn
} from './weixin-host-accounts'
import { WeixinBridge } from './weixin-bridge'
import {
  defaultWeixinCredentialStorePath,
  WeixinCredentialStore,
  type WeixinAccountCredential
} from './weixin-credential-store'
import { WeixinLoginCoordinator } from './weixin-host-login'
import type { WeixinLoginAccount } from './weixin-login-session'
import { handleWeixinMessages } from './weixin-host-messages'
import { clearOwedWeixinReplies } from './weixin-reply-drain'
import { weixinReplyJournal } from './weixin-reply-journal'
import { retryWeixinAccount, type WeixinRetryOutcome } from './weixin-host-recovery'
import { WeixinPollerManager, type WeixinPollerDiagnostics } from './weixin-poller'
import {
  activateWeixinAccount,
  startWeixinPoller,
  type WeixinAccountActivation
} from './weixin-host-clients'
import type { WeixinProtocolClient, WeixinProtocolClientOptions } from './weixin-protocol-client'
import { WeixinRouter } from './weixin-router'
import { defaultWeixinStatePath, WeixinStateStore } from './weixin-state-store'
import { weixinConnectorOn } from './weixin-switch'

export type { WeixinUpdateBotFn } from './weixin-host-accounts'

export type WeixinHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: WeixinCredentialStore
  stateStore?: WeixinStateStore
  isEnabled?: () => boolean
  /** Test seam: the offline fake server's base; requires `allowLoopbackBase`. */
  apiBaseUrl?: string
  allowLoopbackBase?: boolean
  fetchFn?: typeof fetch
  now?: () => number
  updateBot?: WeixinUpdateBotFn
  onStateChanged?: () => void
}

export class WeixinHostService {
  readonly credentialStore: WeixinCredentialStore
  readonly stateStore: WeixinStateStore
  readonly poller: WeixinPollerManager
  readonly router: WeixinRouter
  readonly bridge: WeixinBridge
  private readonly isEnabled: () => boolean
  private readonly accounts = new Map<string, WeixinAccountCredential>()
  private readonly clients = new Map<string, WeixinProtocolClient>()
  private readonly replyProblems = new Map<string, string>()
  private readonly login: WeixinLoginCoordinator
  private started = false

  constructor(private readonly deps: WeixinHostServiceDeps) {
    this.isEnabled = deps.isEnabled ?? weixinConnectorOn
    this.credentialStore =
      deps.credentialStore ??
      new WeixinCredentialStore(defaultWeixinCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new WeixinStateStore(defaultWeixinStatePath(deps.userDataPath))
    this.router = new WeixinRouter({
      stateStore: this.stateStore,
      getAccount: (id) => this.accounts.get(id) ?? null,
      getBot: (botId) => this.deps.getBots().find((bot) => bot.id === botId) ?? null,
      ...(this.deps.now ? { now: this.deps.now } : {})
    })
    this.bridge = new WeixinBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (id) => this.clients.get(id) ?? null,
      listAccountIds: () => [...this.clients.keys()],
      getBotForAccount: (id) => {
        const credential = this.accounts.get(id)
        return credential
          ? (this.deps.getBots().find((bot) => bot.id === credential.botId) ?? null)
          : null
      },
      replyJournal: () => weixinReplyJournal(this.deps.replyJournal),
      onReplyProblem: (ilinkBotId, problem) => {
        this.replyProblems.set(ilinkBotId, problem)
        this.deps.onStateChanged?.()
      },
      onReplyDelivered: (ilinkBotId) => {
        // An answer landed, so an older "reply paused" reason no longer describes this account.
        if (this.replyProblems.delete(ilinkBotId)) {
          this.deps.onStateChanged?.()
        }
      },
      ...(this.deps.now ? { now: this.deps.now } : {})
    })
    this.poller = new WeixinPollerManager({
      stateStore: this.stateStore,
      clientOptions: this.clientOptions(),
      onStateChange: () => this.deps.onStateChanged?.(),
      onMessages: async (target, messages) => {
        await handleWeixinMessages(
          {
            account: this.accounts.get(target.ilinkBotId) ?? null,
            router: this.router,
            bridge: this.bridge
          },
          messages
        )
      },
      ...(this.deps.now ? { now: this.deps.now } : {})
    })
    this.login = new WeixinLoginCoordinator({
      clientOptions: () => this.clientOptions(),
      onConfirmed: (botId, account) =>
        this.attachLoginAccount(botId, account).then(() => undefined),
      onStatusChange: () => this.deps.onStateChanged?.(),
      ...(this.deps.now ? { now: this.deps.now } : {})
    })
  }

  private clientOptions(): WeixinProtocolClientOptions {
    return {
      ...(this.deps.apiBaseUrl ? { baseUrl: this.deps.apiBaseUrl } : {}),
      ...(this.deps.allowLoopbackBase ? { allowLoopbackBase: true } : {}),
      ...(this.deps.fetchFn ? { fetchFn: this.deps.fetchFn } : {})
    }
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
    const saved = await this.credentialStore.listAccounts()
    if (!this.started) {
      return
    }
    const known = new Set(this.deps.getBots().map((bot) => bot.id))
    for (const credential of saved) {
      // The credential file is machine-wide; an unknown record may be another profile's.
      if (known.has(credential.botId)) {
        this.activate(credential)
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
    this.login.cancel()
    this.bridge.stopWatching()
    void this.poller.stopAll()
    this.clients.clear()
    this.accounts.clear()
  }

  private isLive(): boolean {
    return this.started && this.isEnabled()
  }

  private activation(): WeixinAccountActivation {
    return {
      accounts: this.accounts,
      clients: this.clients,
      poller: this.poller,
      clientOptions: () => this.clientOptions(),
      ...(this.deps.apiBaseUrl ? { apiBaseUrl: this.deps.apiBaseUrl } : {}),
      isLive: () => this.isLive()
    }
  }

  private activate(credential: WeixinAccountCredential): void {
    activateWeixinAccount(this.activation(), credential)
  }

  private startPollerFor(credential: WeixinAccountCredential): void {
    startWeixinPoller(this.activation(), credential)
  }

  /** Starts a bind scan for one bot; a scan already running is replaced. */
  async startLogin(botId: string): Promise<ConnectorWeixinLoginStatus> {
    if (!this.isLive()) {
      return { state: 'failed', reason: BOT_WEIXIN_OFF }
    }
    return await this.login.start(botId)
  }

  loginStatus(): ConnectorWeixinLoginStatus {
    return this.login.status()
  }

  submitLoginVerifyCode(code: string): boolean {
    return this.login.submitVerifyCode(code)
  }

  cancelLogin(): void {
    this.login.cancel()
    this.deps.onStateChanged?.()
  }

  private accountDeps(): WeixinAccountDeps {
    return {
      credentialStore: this.credentialStore,
      stateStore: this.stateStore,
      getBots: this.deps.getBots,
      ...(this.deps.updateBot ? { updateBot: this.deps.updateBot } : {}),
      stopPoller: (id) => this.poller.stopAccount(id),
      clearOwedReplies: (id) =>
        clearOwedWeixinReplies(weixinReplyJournal(this.deps.replyJournal), id),
      onAccountDropped: (id) => {
        // A leaving account keeps no retry chain, whatever a drain still in flight finds.
        this.bridge.stopAccount(id)
        this.accounts.delete(id)
        this.clients.delete(id)
        this.replyProblems.delete(id)
      },
      onAccountUpdated: (credential) => {
        const live = this.accounts.get(credential.ilinkBotId)
        // A re-scan or disconnect during the confirmation wins; never resurrect that old sign-in.
        if (live && live.botToken === credential.botToken) {
          this.accounts.set(credential.ilinkBotId, credential)
        }
      },
      ...(this.deps.onStateChanged ? { onStateChanged: this.deps.onStateChanged } : {}),
      toStatus: (credential) => this.toStatus(credential)
    }
  }

  private async attachLoginAccount(
    botId: string,
    account: WeixinLoginAccount
  ): Promise<ConnectorWeixinAccountStatus> {
    return await attachWeixinLoginAccount(
      {
        ...this.accountDeps(),
        activate: (credential) => this.activate(credential),
        isLive: () => this.isLive(),
        startWatching: () => this.bridge.startWatching()
      },
      botId,
      account
    )
  }

  /** Local owner confirmation: the only way a Weixin sender becomes the owner who may wake the bot. */
  async confirmOwner(
    ilinkBotId: string,
    userId: string,
    name?: string
  ): Promise<ConnectorWeixinAccountStatus | null> {
    if (!this.isLive()) {
      throw new Error(BOT_WEIXIN_OFF)
    }
    return await confirmWeixinOwner(this.accountDeps(), ilinkBotId, userId, name)
  }

  async detachAccount(ilinkBotId: string, options?: { keepRecord?: boolean }): Promise<void> {
    await detachWeixinAccount(this.accountDeps(), ilinkBotId, options)
  }

  async forgetBot(botId: string): Promise<void> {
    await forgetWeixinBot(this.accountDeps(), botId)
  }

  /** Restarts listening from the saved cursor. A server-side pause is waited out, not bypassed. */
  async retryPoller(ilinkBotId: string): Promise<WeixinRetryOutcome> {
    return await retryWeixinAccount(
      {
        credential: this.accounts.get(ilinkBotId) ?? null,
        isLive: () => this.isLive(),
        stateStore: this.stateStore,
        stopPoller: (id) => this.poller.stopAccount(id),
        startPoller: (credential) => this.startPollerFor(credential),
        onProblemCleared: (id) => this.replyProblems.delete(id),
        now: () => this.deps.now?.() ?? Date.now()
      },
      ilinkBotId
    )
  }

  getClient = (ilinkBotId: string): WeixinProtocolClient | null =>
    this.clients.get(ilinkBotId) ?? null
  getCredential = (ilinkBotId: string): WeixinAccountCredential | null =>
    this.accounts.get(ilinkBotId) ?? null
  getPollerDiagnostics = (ilinkBotId: string): WeixinPollerDiagnostics | null =>
    this.poller.getDiagnostics(ilinkBotId)
  getReplyProblem = (ilinkBotId: string): string | null =>
    this.replyProblems.get(ilinkBotId) ?? null
  listIgnored = (ilinkBotId: string): ReturnType<WeixinRouter['recentIgnores']> =>
    this.router.recentIgnores(ilinkBotId)
  repliesFilled = (): void => void this.bridge.drainReplies()
  listStatuses = (): ConnectorWeixinAccountStatus[] =>
    [...this.accounts.values()].map((credential) => this.toStatus(credential))

  toStatus(credential: WeixinAccountCredential): ConnectorWeixinAccountStatus {
    return weixinAccountStatus({
      credential,
      pendingOwner: this.stateStore.getPendingOwner(credential.ilinkBotId),
      poller: this.poller.getDiagnostics(credential.ilinkBotId),
      replyProblem: this.replyProblems.get(credential.ilinkBotId) ?? null,
      sessionPausedUntil: this.stateStore.getSessionPausedUntil(credential.ilinkBotId),
      now: this.deps.now?.() ?? Date.now()
    })
  }
}
