import { open } from 'node:fs/promises'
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
import type { Binding } from './feishu-binding'
import { feishuStore, type FeishuStore } from './feishu-store-ops'
import { listProfiles } from './feishu-cli'
import { canStoreFeishuSecret, reserveFeishuSetup } from './feishu-connect-reservation'
import { readFeishuLocalState } from './feishu-local-state'
import {
  stageFeishuFile,
  wakeFeishuConnections,
  watchFeishuConnections
} from './feishu-local-connections'
import { FeishuConnection } from './feishu-connection'
import { FeishuQrAuth } from './feishu-qr-auth'
import { removeFeishuLocal } from './feishu-local-remove'
import { feishuReservationError } from './feishu-reservation-error'
import { restoreFeishuBindings } from './feishu-local-restore'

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
      connect: (bot, setup, signal) => this.qrConnect(bot, setup, signal),
      log: (message) => console.warn('[feishu-qr]', message)
    })
    this.opening = restoreFeishuBindings({
      file: this.file,
      scope: this.scope,
      inbox: this.inbox,
      runtime: this.runtime,
      stopping: () => this.stopping,
      launch: (binding, secret, pair, awaitingPair) =>
        this.launch(binding, secret, pair, awaitingPair)
    }).catch(() => {
      this.restoreFailed = true
    })
    this.unwatch = runtime.onBotsWritten(() => {
      for (const [bot, connection] of this.active) {
        if (!runtime.bots.list().some((b) => b.id === bot)) {
          void this.remove(bot, { force: true }).catch(() =>
            console.warn('[feishu] Could not remove the deleted bot’s binding')
          )
        } else {
          connection.wake()
        }
      }
    })
  }
  private launch(
    b: Binding,
    secret: string | null,
    pair: boolean,
    awaitingPair = false
  ): FeishuConnection {
    const c = new FeishuConnection(this.runtime, this.inbox, this.scope, b)
    this.active.set(b.bot, c)
    c.start(secret, pair, awaitingPair)
    return c
  }
  private track(work: Promise<void>): Promise<void> {
    this.connecting.add(work)
    return work.finally(() => this.connecting.delete(work))
  }
  private qrConnect(bot: string, setup: FeishuSetup, signal?: AbortSignal): Promise<void> {
    return this.track(this.connectBot(bot, setup, { awaitPairing: true, signal }))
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
    return readFeishuLocalState(
      this.restoreFailed,
      this.failedRemovals.has(bot),
      this.active.get(bot)
    )
  }
  async profiles(): Promise<string[]> {
    return (await listProfiles()).map((p) => p.name)
  }
  async connect(bot: string, setup: FeishuSetup): Promise<void> {
    await this.track(this.connectBot(bot, setup))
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
    } catch (error) {
      throw new Error(feishuReservationError(error))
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
    const launched = this.launch(
      binding,
      'appSecret' in setup ? setup.appSecret : null,
      !options.awaitPairing,
      options.awaitPairing === true
    )
    if (signal?.aborted || this.stopping) {
      // remove() cannot run once stopping() is true, so release this freshly launched instance directly.
      await launched.stop().catch(() => {})
      if (this.active.get(bot) === launched) {
        this.active.delete(bot)
      }
      this.failedRemovals.delete(bot)
      await this.inbox.remove(this.scope, bot, binding.account)
      if (signal?.aborted) {
        signal.throwIfAborted()
      }
    }
    this.runtime.notifyBotsChanged({ botIds: [bot], kinds: ['settings'] })
  }
  async startPairing(bot: string): Promise<FeishuLocalState> {
    await this.opening
    const connection = this.active.get(bot)
    if (!connection || this.stopping || this.restoreFailed) {
      throw new Error('Connect Feishu before pairing')
    }
    if (this.retiring.has(bot) || this.failedRemovals.has(bot)) {
      throw new Error('The Feishu connection is being removed')
    }
    if (!connection.startPairing()) {
      throw new Error('This Feishu connection cannot start pairing')
    }
    this.runtime.notifyBotsChanged({ botIds: [bot], kinds: ['settings'] })
    return this.state(bot)
  }
  async updateRules(bot: string, rules: FeishuRules): Promise<void> {
    await this.opening
    const connection = this.active.get(bot)
    if (!connection || this.stopping || this.restoreFailed) {
      throw new Error('Connect Feishu before changing access rules')
    }
    if (this.retiring.has(bot) || this.failedRemovals.has(bot)) {
      throw new Error('The Feishu connection is being removed')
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
  remove(bot: string, options?: { force?: boolean }): Promise<void> {
    return removeFeishuLocal(
      {
        opening: this.opening,
        stopping: () => this.stopping,
        active: this.active,
        retiring: this.retiring,
        failedRemovals: this.failedRemovals,
        inbox: this.inbox,
        scope: this.scope,
        notify: (target) =>
          this.runtime.notifyBotsChanged({ botIds: [target], kinds: ['settings'] })
      },
      bot,
      options
    )
  }
  stageFile(
    botId: string,
    externalId: string,
    mid: string,
    name: string,
    bytes: Buffer
  ): Promise<void> {
    return stageFeishuFile(
      this.active.get(botId),
      this.stopping || this.retiring.has(botId) || this.failedRemovals.has(botId),
      externalId,
      mid,
      name,
      bytes
    )
  }
  repliesFilled(): void {
    wakeFeishuConnections(this.active.values(), this.stopping)
  }
  rewatch(): void {
    watchFeishuConnections(this.active.values(), this.stopping)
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
