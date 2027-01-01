import { attachWeComManaged, ensureWeComManaged, type ManagedWeComBot } from './wecom-managed-bot'
import { connectWeComCredentials } from './wecom-connect'
import {
  findWeComOwnerPlace,
  findWeComPeople,
  listWeComSeenGroupRefs,
  postWeComMarkdown,
  postWeComMarkdownResult,
  wecomDiagnostics
} from './wecom-host-queries'
// WeComHostService: manages WeCom Smart Bot long-connection transports, credentials, pairing and outbox.
import { botWeComBots, type Bot } from '#shared/bot-types'
import {
  BOT_WECOM_BOT_ID_IN_USE,
  type ConnectorWeComBotStatus,
  type ConnectorWeComConnectResult
} from '#shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { localReplyJournal } from '../local-connectors/disconnect-replies'
import type { OutboundFileItem, OutboundFileSendResult } from '../local-connectors/outbound-files'
import type { OwnerPlaceTarget } from '../local-connectors/admission'
import { WeComBridge } from './wecom-bridge'
import {
  defaultWeComCredentialStorePath,
  WeComCredentialStore,
  type WeComBotCredential,
  type WeComBotCredentialInput
} from './wecom-credential-store'
import type { WeComHostApi, WeComHostDeps } from './wecom-host-api'
import { wecomLinkEdit, wecomOwnerEdit } from './wecom-link-record'
import { toWeComBotStatus } from './wecom-host-status'
import { finalizeWeComReplacement, scheduleWeComReplacementRetry } from './wecom-replacement'
import { sendWeComFiles } from './wecom-outbound-files'
import { WeComPairingCodes } from './wecom-pairing'
import { WeComReplyDrainer } from './wecom-reply-drainer'
import { defaultWeComStatePath, WeComStateStore } from './wecom-state-store'
import type { WeComTransport, WeComTransportFactory } from './wecom-transport'
import { wecomConnectorOn } from './wecom-switch'

export type WeComHostServiceOptions = {
  stateStore?: WeComStateStore
  connectTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  retryBaseMs?: number
  loadTransportFactory?: () => Promise<WeComTransportFactory>
}

export class WeComHostService implements WeComHostApi {
  readonly credentialStore: WeComCredentialStore
  readonly stateStore: WeComStateStore
  readonly bridge: {
    sendFiles(
      externalId: string,
      replyId: string,
      files: readonly OutboundFileItem[]
    ): Promise<OutboundFileSendResult>
  }
  readonly managed = new Map<string, ManagedWeComBot>()
  readonly credentialsCache = new Map<string, WeComBotCredential>()
  readonly pairing: WeComPairingCodes
  readonly bridgeCore: WeComBridge
  readonly drainer: WeComReplyDrainer
  readonly now: () => number
  readonly connectTimeoutMs: number
  readonly pendingReplacements = new Map<string, string>()
  lifecycleGeneration = 0
  isStopped = false
  private started = false
  private startPromise: Promise<void> | null = null
  readonly replacementTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly botEpochs = new Map<string, number>()
  private readonly replacementWork = new Set<Promise<unknown>>()
  private readonly defaultTransportFactoryOverride?: () => Promise<WeComTransportFactory>

  constructor(
    readonly deps: WeComHostDeps,
    options: WeComHostServiceOptions = {}
  ) {
    this.credentialStore =
      deps.credentialStore ??
      new WeComCredentialStore(defaultWeComCredentialStorePath(deps.userDataPath))
    this.stateStore =
      options.stateStore ?? new WeComStateStore(defaultWeComStatePath(deps.userDataPath))
    this.now = deps.now ?? Date.now
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000
    this.defaultTransportFactoryOverride = options.loadTransportFactory
    this.pairing = new WeComPairingCodes(this.now)
    this.bridge = {
      sendFiles: (externalId, _replyId, files) =>
        sendWeComFiles(
          (id) => this.getTransport(id),
          externalId,
          files,
          (id) => this.drainer.drainSettled(id)
        )
    }
    this.drainer = new WeComReplyDrainer({
      journal: () => this.journal(),
      getCredential: (id) => this.credentialsCache.get(id),
      getTransport: (id) => this.getTransport(id),
      getBotName: (id) => {
        const cred = this.credentialsCache.get(id)
        return this.findOrcaBot(cred?.botId)?.name ?? cred?.botName
      },
      isEnabled: () => this.isEnabled(),
      stateStore: this.stateStore,
      ...(options.sleep ? { sleep: options.sleep } : {}),
      ...(options.retryBaseMs !== undefined ? { retryBaseMs: options.retryBaseMs } : {})
    })
    this.bridgeCore = new WeComBridge({
      getBots: this.deps.getBots,
      getCredential: (id) => this.credentialsCache.get(id),
      updateCredential: async (id, patch, expected) => {
        const updated = await this.credentialStore.updateBot(id, patch, expected)
        if (updated) {
          this.credentialsCache.set(id, updated)
          const entry = this.managed.get(id)
          if (entry) {
            entry.cred = updated
          }
        }
        return updated
      },
      getTransport: (id) => this.getTransport(id),
      seam: this.deps.seam,
      host: this.deps.host,
      stateStore: this.stateStore,
      pairing: {
        ensure: (id) => this.pairing.ensure(id),
        matches: (id, text) => this.pairing.matches(id, text),
        clear: (id) => this.pairing.clear(id)
      },
      now: this.now,
      onOwnerPaired: async (botId, botWid, ownerUserId, ownerName) => {
        const generation = this.lifecycleGeneration
        const cred = this.credentialsCache.get(botWid)
        await this.deps
          .updateBot(botId, (saved) => {
            const link = {
              wecomBotId: botWid,
              ...(cred?.botName || saved.name ? { botName: cred?.botName || saved.name } : {}),
              ownerWeComUserId: ownerUserId,
              ...(ownerName ? { ownerName } : {})
            }
            if (!botWeComBots(saved).some((b) => b.wecomBotId === botWid)) {
              // A full-slot staged replacement isn't in wecomBots yet; finalizeWeComReplacement
              // below swaps the old link to this botWid once record persistence succeeds.
              if (this.pendingReplacements.has(botWid)) {
                return {}
              }
              return wecomLinkEdit(saved, link) ?? {}
            }
            return wecomOwnerEdit(saved, botWid, {
              ownerWeComUserId: ownerUserId,
              ...(ownerName ? { ownerName } : {})
            })
          })
          .catch((error) => console.warn('[wecom] could not save owner link on bot record', error))
        try {
          await this.deps.onOwnerPaired?.(botId, botWid, ownerUserId)
        } finally {
          if (generation === this.lifecycleGeneration) {
            await this.runReplacement(botId, botWid)
            scheduleWeComReplacementRetry(this, botId, botWid, generation)
          }
        }
      },
      onStateChanged: () => this.deps.onStateChanged?.()
    })
  }

  isEnabled(): boolean {
    return (this.deps.isEnabled ?? wecomConnectorOn)()
  }

  private journal(): ConnectorReplyJournal | null {
    return this.deps.replyJournal ? this.deps.replyJournal() : localReplyJournal()
  }

  findOrcaBot(botId: string | undefined): Bot | undefined {
    return botId ? this.deps.getBots().find((b) => b.id === botId) : undefined
  }

  async defaultTransportFactory(): Promise<WeComTransportFactory> {
    if (this.defaultTransportFactoryOverride) {
      return this.defaultTransportFactoryOverride()
    }
    if (this.deps.transportFactory) {
      return this.deps.transportFactory
    }
    const { createWeComTransport } = await import('./wecom-transport-client')
    return createWeComTransport
  }

  getTransport(botWid: string): WeComTransport | null {
    return this.managed.get(botWid)?.transport ?? null
  }

  async start(): Promise<void> {
    if (this.started) {
      return this.startPromise ?? Promise.resolve()
    }
    this.started = true
    this.isStopped = false
    this.startPromise = this.doStart()
    return this.startPromise
  }

  private async doStart(): Promise<void> {
    const generation = ++this.lifecycleGeneration
    this.drainer.start()
    if (!this.isEnabled()) {
      return
    }
    await this.stateStore.load().catch(() => undefined)
    // Propagate unreadable credentials so the lifecycle can offer overwrite recovery.
    const saved = await this.credentialStore.listBots()
    for (const cred of saved) {
      this.credentialsCache.set(cred.botWid, cred)
    }
    // Recover replacement targets persisted across restart (before any reconnect can trigger a claim).
    for (const cred of saved) {
      if (cred.replaceBotWid && cred.replaceBotWid !== cred.botWid) {
        this.pendingReplacements.set(cred.botWid, cred.replaceBotWid)
      }
    }
    for (const cred of saved) {
      if (generation !== this.lifecycleGeneration || !this.isEnabled()) {
        return
      }
      const bot = this.findOrcaBot(cred.botId)
      const linked = bot && botWeComBots(bot).some((w) => w.wecomBotId === cred.botWid)
      const stagedReplacement = Boolean(
        cred.replaceBotWid &&
        cred.replaceBotWid !== cred.botWid &&
        bot &&
        botWeComBots(bot).some((w) => w.wecomBotId === cred.replaceBotWid)
      )
      if (bot && (linked || stagedReplacement)) {
        await this.ensureManaged(cred, true)
      }
      await this.runReplacement(cred.botId, cred.botWid, generation)
    }
    this.bridgeCore.startWatching()
    for (const botWid of this.managed.keys()) {
      const entry = this.managed.get(botWid)
      this.drainer.noteBot(botWid)
      this.drainer.bind(botWid, entry?.cred.installationId)
    }
    this.deps.onStateChanged?.()
  }

  async ensureStarted(): Promise<void> {
    if (!this.started) {
      await this.start()
    }
  }

  async ensureManaged(cred: WeComBotCredential, connect = true): Promise<ManagedWeComBot> {
    return ensureWeComManaged(this, cred, connect)
  }

  botGeneration(botWid: string): number {
    return this.botEpochs.get(botWid) ?? 0
  }

  runReplacement(
    botId: string,
    botWid: string,
    generation: number = this.lifecycleGeneration
  ): Promise<void> {
    if (generation !== this.lifecycleGeneration) {
      return Promise.resolve()
    }
    const work = finalizeWeComReplacement(this, botId, botWid, generation)
    return this.trackWork(work)
  }

  private trackWork<T>(work: Promise<T>): Promise<T> {
    this.replacementWork.add(work)
    void work.then(
      () => this.replacementWork.delete(work),
      () => this.replacementWork.delete(work)
    )
    return work
  }

  async stop(): Promise<void> {
    this.started = false
    this.isStopped = true
    this.lifecycleGeneration += 1
    this.bridgeCore.stopWatching()
    this.drainer.stop()
    for (const timer of this.replacementTimers.values()) {
      clearTimeout(timer)
    }
    this.replacementTimers.clear()
    for (const entry of this.managed.values()) {
      entry.transport.disconnect()
    }
    this.managed.clear()
    this.pairing.clearAll()
    while (this.replacementWork.size > 0) {
      await Promise.allSettled(this.replacementWork)
    }
    await this.bridgeCore.whenIdle()
    await this.stateStore.whenIdle()
    this.startPromise = null
  }

  async attachBot(credInput: WeComBotCredentialInput): Promise<ConnectorWeComBotStatus> {
    if (!this.isEnabled()) {
      throw new Error('wecom_off')
    }
    await this.ensureStarted()
    const existing =
      this.credentialsCache.get(credInput.botWid) ??
      (await this.credentialStore.getBot(credInput.botWid))
    if (existing && existing.botId !== credInput.botId) {
      throw new Error(BOT_WECOM_BOT_ID_IN_USE)
    }
    const heldByOtherBot = this.deps
      .getBots()
      .some(
        (b) =>
          b.id !== credInput.botId && botWeComBots(b).some((w) => w.wecomBotId === credInput.botWid)
      )
    if (heldByOtherBot) {
      throw new Error(BOT_WECOM_BOT_ID_IN_USE)
    }
    const saved = await attachWeComManaged(this, credInput)
    this.bridgeCore.startWatching()
    this.deps.onStateChanged?.()
    return this.toStatus(saved.botWid, saved)
  }

  async disconnectTransport(botWid: string): Promise<void> {
    const entry = this.managed.get(botWid)
    entry?.transport.disconnect()
    this.managed.delete(botWid)
    this.deps.onStateChanged?.()
  }

  async detachBot(botWid: string): Promise<void> {
    this.botEpochs.set(botWid, this.botGeneration(botWid) + 1)
    clearTimeout(this.replacementTimers.get(botWid))
    this.replacementTimers.delete(botWid)
    const entry = this.managed.get(botWid)
    entry?.transport.disconnect()
    this.managed.delete(botWid)
    this.credentialsCache.delete(botWid)
    this.pairing.clear(botWid)
    this.bridgeCore.clearBot(botWid)
    this.pendingReplacements.delete(botWid)
    for (const [newWid, oldWid] of this.pendingReplacements) {
      if (oldWid === botWid) {
        this.pendingReplacements.delete(newWid)
      }
    }
    await this.credentialStore.deleteBot(botWid)
    await this.drainer.clearBot(botWid)
    await this.stateStore.purgeBot(botWid).catch(() => undefined)
    this.deps.onStateChanged?.()
  }

  async getCredential(botWid: string): Promise<WeComBotCredential | null> {
    const cached = this.credentialsCache.get(botWid)
    if (cached) {
      return cached
    }
    const stored = await this.credentialStore.getBot(botWid)
    if (stored) {
      this.credentialsCache.set(botWid, stored)
    }
    return stored
  }

  toStatus(botWid: string, credOverride?: WeComBotCredential): ConnectorWeComBotStatus {
    return toWeComBotStatus(this, botWid, credOverride)
  }

  async listBotStates(): Promise<ConnectorWeComBotStatus[]> {
    await this.ensureStarted()
    const known = new Set<string>()
    for (const bot of this.deps.getBots()) {
      for (const link of botWeComBots(bot)) {
        if (this.credentialsCache.has(link.wecomBotId)) {
          known.add(link.wecomBotId)
        }
      }
    }
    for (const [botWid, cred] of this.credentialsCache) {
      if (this.findOrcaBot(cred.botId)) {
        known.add(botWid)
      }
    }
    return [...known].map((id) => this.toStatus(id))
  }

  async connectWithCredentials(
    input: {
      botId: string
      botWid: string
      secret: string
      wsUrl?: string
      replaceBotWid?: string
    },
    opts?: { shouldProceed?: () => boolean }
  ): Promise<ConnectorWeComConnectResult> {
    return connectWeComCredentials(this, input, opts)
  }

  async completePairing(
    botWid: string
  ): Promise<{ paired: true; status: ConnectorWeComBotStatus } | { paired: false }> {
    const stored = await this.credentialStore.getBot(botWid)
    if (stored?.ownerUserId) {
      this.credentialsCache.set(botWid, stored)
      const entry = this.managed.get(botWid)
      if (entry) {
        entry.cred = stored
      }
      await this.deps
        .updateBot(stored.botId, (saved) =>
          wecomOwnerEdit(saved, botWid, {
            ownerWeComUserId: stored.ownerUserId!,
            ...(stored.ownerName ? { ownerName: stored.ownerName } : {})
          })
        )
        .catch(() => undefined)
      return { paired: true, status: this.toStatus(botWid, stored) }
    }
    return { paired: false }
  }

  async claimState(botWid: string): Promise<{ code?: string; bot?: ConnectorWeComBotStatus }> {
    const cred = await this.getCredential(botWid)
    if (!cred) {
      return {}
    }
    const status = this.toStatus(botWid, cred)
    if (status.ownerWeComUserId) {
      return { bot: status }
    }
    return { code: this.pairing.ensure(botWid), bot: status }
  }

  async retry(botWid: string): Promise<void> {
    const entry = this.managed.get(botWid)
    if (entry) {
      entry.authError = undefined
      entry.lastError = undefined
      if (entry.connectionState === 'paused' || entry.connectionState === 'auth_error') {
        entry.connectionState = 'reconnecting'
      }
      entry.transport.reconnectNow()
      this.drainer.kick(botWid)
      this.deps.onStateChanged?.()
      return
    }
    const cred = await this.getCredential(botWid)
    if (cred) {
      await this.ensureManaged(cred, false)
      const created = this.managed.get(botWid)
      created?.transport.reconnectNow()
      this.deps.onStateChanged?.()
    }
  }

  async forgetBot(botId: string): Promise<void> {
    const all = await this.credentialStore
      .getBotsForBot(botId)
      .catch((): WeComBotCredential[] => [])
    const ids = new Set<string>([
      ...all.map((c) => c.botWid),
      ...[...this.credentialsCache.values()].filter((c) => c.botId === botId).map((c) => c.botWid)
    ])
    const failures: unknown[] = []
    for (const botWid of ids) {
      try {
        await this.detachBot(botWid)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `Failed to detach ${failures.length} WeCom bot(s)`)
    }
  }

  async disconnectForBot(botId: string, botWid: string): Promise<void> {
    const cred = await this.getCredential(botWid)
    if (cred && cred.botId === botId) {
      await this.detachBot(botWid)
    }
  }

  async findPeople(
    botWid: string,
    query: string
  ): Promise<{
    people: { userId: string; name: string }[]
    groups: { chatId: string; name: string }[]
  }> {
    return findWeComPeople(this, botWid, query)
  }

  async ownerPlace(botId: string): Promise<OwnerPlaceTarget | null> {
    return findWeComOwnerPlace(this, botId)
  }

  repliesFilled(): void {
    this.drainer.kick()
  }

  async diagnostics(botWid: string): Promise<Record<string, unknown>> {
    return wecomDiagnostics(this, botWid)
  }

  async postMarkdown(externalId: string, text: string): Promise<boolean> {
    return postWeComMarkdown(this, externalId, text)
  }

  async postMarkdownResult(externalId: string, text: string) {
    return postWeComMarkdownResult(this, externalId, text)
  }

  listSeenGroupRefs(botWid: string): { ref: string; label: string; lastSeenAt: number }[] {
    return listWeComSeenGroupRefs(this.stateStore, botWid)
  }

  getDrainNow(): number {
    return this.now()
  }
}
