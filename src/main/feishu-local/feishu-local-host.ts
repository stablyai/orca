import { access, open } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  FeishuLocalState,
  FeishuQrBeginResult,
  FeishuQrRules,
  FeishuQrStatus,
  FeishuRules,
  FeishuSetup
} from '../../shared/bots/feishu-local'
import { dmKey, type Binding } from './feishu-binding'
import { feishuStore, type FeishuStore } from './feishu-store-ops'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { listProfiles } from './feishu-cli'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { canStoreFeishuSecret, reserveFeishuSetup } from './feishu-connect-reservation'
import { FeishuConnection } from './feishu-connection'
import { FeishuQrAuth } from './feishu-qr-auth'

export class FeishuLocalHost {
  private readonly inbox: FeishuStore
  private readonly qr: FeishuQrAuth
  private readonly active = new Map<string, FeishuConnection>()
  private readonly opening: Promise<void>
  private stopping = false
  private restoreFailed = false
  private readonly file: string
  private readonly scope: string
  private readonly connecting = new Set<Promise<void>>()
  private readonly failedRemovals = new Set<string>()
  private readonly retiring = new Map<string, Promise<void>>()
  private readonly unwatch: () => void
  constructor(
    private readonly runtime: OrcaRuntimeService,
    root: string,
    profile: string
  ) {
    this.file = join(root, 'feishu-local.sqlite')
    this.scope = relative(root, profile).split(sep).join('/')
    this.inbox = feishuStore(runtime.botsDb, this.file)
    this.qr = new FeishuQrAuth({
      connect: (bot, setup, signal) => this.connectBot(bot, setup, { awaitPairing: true, signal }),
      log: (message) => console.warn('[feishu-qr]', message)
    })
    this.opening = this.restore().catch(() => {
      this.restoreFailed = true
    })
    this.unwatch = runtime.onBotsWritten(() => {
      for (const [bot, connection] of this.active) {
        if (!runtime.bots.list().some((b) => b.id === bot)) {
          void this.remove(bot).catch(() =>
            console.warn('[feishu] Could not remove the deleted bot’s binding')
          )
        } else {
          connection.wake()
        }
      }
    })
  }
  private async restore(): Promise<void> {
    try {
      await access(this.file)
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        return
      }
      throw error
    }
    if (this.stopping) {
      return
    }
    for (const b of await this.inbox.bindings(this.scope)) {
      if (this.stopping) {
        return
      }
      let secret: string | null = null
      if (b.profile === null) {
        const sealed = await this.inbox.credential(b.account)
        try {
          if (sealed) {
            secret = getSecretStore().decryptString(Buffer.from(sealed, 'base64'))
          }
        } catch {
          /* Leave an unreadable credential disconnected. */
        }
      }
      if (this.stopping) {
        return
      }
      if (this.runtime.bots.list().some((bot) => bot.id === b.bot)) {
        this.launch(b, secret, false, b.awaitingPair)
      } else {
        await this.inbox.remove(this.scope, b.bot, b.account)
      }
    }
  }
  private launch(b: Binding, secret: string | null, pair: boolean, awaitingPair = false): void {
    const c = new FeishuConnection(this.runtime, this.inbox, this.scope, b)
    this.active.set(b.bot, c)
    c.start(secret, pair, awaitingPair)
  }
  async qrBegin(bot: string, setup: FeishuQrRules): Promise<FeishuQrBeginResult> {
    await this.opening
    if (this.botUnavailable(bot)) {
      throw new Error('The bot is unavailable or already connected')
    }
    if (!canStoreFeishuSecret()) {
      throw new Error('Protected credential storage is unavailable on this host')
    }
    return this.qr.begin(bot, setup)
  }
  qrStatus(bot: string, sessionId: string): FeishuQrStatus {
    return this.qr.status(bot, sessionId)
  }
  qrCancel(bot: string, sessionId: string): { cancelled: boolean } {
    return { cancelled: this.qr.cancel(bot, sessionId) }
  }
  async state(bot: string): Promise<FeishuLocalState> {
    await this.opening
    if (this.restoreFailed) {
      throw new Error('Could not read Feishu bindings')
    }
    if (this.failedRemovals.has(bot)) {
      return { status: 'disconnect-failed' }
    }
    return this.active.get(bot)?.state() ?? { status: 'off', qrAvailable: canStoreFeishuSecret() }
  }
  async profiles(): Promise<string[]> {
    return (await listProfiles()).map((p) => p.name)
  }
  async connect(bot: string, setup: FeishuSetup): Promise<void> {
    const pending = this.connectBot(bot, setup)
    this.connecting.add(pending)
    try {
      await pending
    } finally {
      this.connecting.delete(pending)
    }
  }
  private botUnavailable(bot: string): boolean {
    return (
      this.restoreFailed ||
      this.stopping ||
      this.retiring.has(bot) ||
      this.active.has(bot) ||
      !this.runtime.bots.enabled() ||
      !this.runtime.bots.list().some((b) => b.id === bot && !b.paused)
    )
  }
  private async connectBot(
    bot: string,
    setup: FeishuSetup,
    options: { awaitPairing?: boolean; signal?: AbortSignal } = {}
  ): Promise<void> {
    const { signal } = options
    await this.opening
    signal?.throwIfAborted()
    if (this.botUnavailable(bot)) {
      throw new Error('The bot is unavailable or already connected')
    }
    signal?.throwIfAborted()
    const reservation = await reserveFeishuSetup(setup, options)
    signal?.throwIfAborted()
    let binding: Binding
    try {
      await (await open(this.file, 'a', 0o600)).close()
      binding = await this.inbox.add(this.scope, bot, reservation)
    } catch {
      throw new Error('Could not reserve this Feishu app for this bot')
    }
    if (signal?.aborted) {
      await this.inbox
        .remove(this.scope, bot, binding.account)
        .catch(() => console.warn('[feishu] Could not roll back a cancelled QR binding'))
      signal.throwIfAborted()
    }
    if (this.stopping || !this.runtime.bots.list().some((b) => b.id === bot && !b.paused)) {
      await this.inbox.remove(this.scope, bot, binding.account)
      throw new Error('The bot is unavailable')
    }
    this.launch(
      binding,
      'appSecret' in setup ? setup.appSecret : null,
      !options.awaitPairing,
      options.awaitPairing === true
    )
    if (signal?.aborted) {
      await this.remove(bot).catch(() =>
        console.warn('[feishu] Could not roll back a cancelled Feishu connection')
      )
      signal.throwIfAborted()
    }
    this.runtime.notifyBotsChanged({ botIds: [bot], kinds: ['settings'] })
  }
  async startPairing(bot: string): Promise<FeishuLocalState> {
    await this.opening
    const connection = this.active.get(bot)
    if (!connection || this.stopping || this.restoreFailed) {
      throw new Error('Connect Feishu before pairing')
    }
    if (!connection.startPairing()) {
      throw new Error('This Feishu connection cannot start pairing')
    }
    this.runtime.notifyBotsChanged({ botIds: [bot], kinds: ['settings'] })
    return connection.state()
  }
  async updateRules(bot: string, rules: FeishuRules): Promise<void> {
    await this.opening
    const connection = this.active.get(bot)
    if (!connection || this.stopping || this.restoreFailed) {
      throw new Error('Connect Feishu before changing access rules')
    }
    if (connection.binding.profile !== null && rules.group) {
      throw new Error('Group access requires app credentials')
    }
    const group = connection.binding.profile === null ? (rules.group ?? undefined) : undefined
    await this.inbox.updateRules(connection.binding.account, rules.dmAllowlist, group)
    // Saving or allowing the refused source answers it; the dialog must stop offering it.
    await this.inbox.clearRefusal(connection.binding.account)
    connection.binding.dmAllowlist = rules.dmAllowlist
    connection.binding.group = group
    this.runtime.notifyBotsChanged({ botIds: [bot], kinds: ['settings'] })
  }
  async remove(bot: string): Promise<void> {
    await this.opening
    const c = this.active.get(bot)
    if (!c || this.stopping) {
      return
    }
    const pending = this.retiring.get(bot)
    if (pending) {
      return pending
    }
    const removal = c
      .stop()
      .then(async () => {
        await this.inbox.remove(this.scope, bot, c.binding.account)
        this.failedRemovals.delete(bot)
        if (this.active.get(bot) === c) {
          this.active.delete(bot)
        }
        this.runtime.notifyBotsChanged({ botIds: [bot], kinds: ['settings'] })
      })
      .catch((error: unknown) => {
        this.failedRemovals.add(bot)
        this.runtime.notifyBotsChanged({ botIds: [bot], kinds: ['settings'] })
        throw error
      })
      .finally(() => this.retiring.delete(bot))
    this.retiring.set(bot, removal)
    return removal
  }
  async stageFile(
    botId: string,
    externalId: string,
    mid: string,
    name: string,
    bytes: Buffer
  ): Promise<void> {
    const c = this.active.get(botId)
    if (
      this.stopping ||
      this.retiring.has(botId) ||
      this.failedRemovals.has(botId) ||
      !c ||
      !c.binding.owner ||
      dmKey(c.binding).externalId !== externalId ||
      !this.runtime.bots.enabled() ||
      !this.runtime.bots.list().some((b) => b.id === botId && !b.paused)
    ) {
      throw new Error('This Feishu conversation cannot receive files')
    }
    await this.inbox.stageFile(c.binding.account, mid, name, bytes)
  }
  repliesFilled(): void {
    for (const c of this.active.values()) {
      c.wake()
    }
  }
  rewatch(): void {
    if (this.stopping) {
      return
    }
    for (const c of this.active.values()) {
      c.watch()
    }
  }
  async stop(): Promise<void> {
    if (this.stopping) {
      return
    }
    this.stopping = true
    this.unwatch()
    this.qr.cancelAll()
    await Promise.allSettled(
      [...this.active.values()]
        .map((c) => c.stop())
        .concat([...this.retiring.values()], [...this.connecting], this.opening)
    )
    this.active.clear()
  }
}
