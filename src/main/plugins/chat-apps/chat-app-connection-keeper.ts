import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { errorMessage } from '#shared/errors/error-message'
import type { ChatIncoming, ChatLogin } from '#shared/plugins/workers/plugin-chat-protocol'
import type { LocalConnectorHostService } from '../../connector-cloud/local-connector-host-lifecycle'
import { onSystemResume } from '../../power/system-power-lifecycle'
import { onPluginRemoved } from '../installation/plugin-removal-events'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppAccount, ChatAppAccountStore, ChatAppHalt } from './chat-app-account-store'
import { ChatAppLine, type ChatAppLineStatus } from './chat-app-line'
import type { ChatAppRemoval, ChatAppRemovals } from './chat-app-removals'
import { logChatApp, onChatAppPluginsChanged, runningChatApp } from './chat-app-plugin-slot'

export type ChatAppConnectionKeeperDeps = {
  store: ChatAppAccountStore
  removals: ChatAppRemovals
  botExists: (botId: string) => boolean
  /** Resolves once Orca decided on the message and saved what it needs; only then is it confirmed. */
  received: (account: ChatAppAccount, message: ChatIncoming) => Promise<void>
  /** Deletes what the plugin saved under an account; throws when it could not. */
  clearPluginData: (pluginKey: string, account: string) => void
  onStateChanged?: () => void
}

export type ChatAppAccountStatus = Omit<ChatAppAccount, 'login' | 'halted'> & ChatAppLineStatus

export type ChatAppConnectResult =
  | { ok: true; account: string }
  | {
      ok: false
      reason: ChatAppHalt['state'] | 'failed' | 'plugin-stopped' | 'in-use' | 'gone'
      text?: string
    }

/**
 * Keeps every account of a chat app plugin connected, on this computer. What changes an account goes
 * through one queue for each app and looks at the account there. What stops it also counts at once.
 */
export class ChatAppConnectionKeeper implements LocalConnectorHostService {
  private readonly lines = new Map<string, ChatAppLine>()
  /** Lines with a login that nobody has proven yet. */
  private readonly tries = new Set<ChatAppLine>()
  private readonly queues = new Map<string, Promise<void>>()
  private stops: (() => void)[] = []
  private stopped = false

  constructor(private readonly deps: ChatAppConnectionKeeperDeps) {}

  async start(): Promise<void> {
    this.stops = [
      onChatAppPluginsChanged(() => this.lines.forEach((line) => line.pluginsChanged())),
      onSystemResume(() => this.lines.forEach((line) => line.computerWokeUp())),
      onPluginRemoved((pluginKey) => {
        const { botExists } = this.deps
        void this.forget((record) => record.pluginKey === pluginKey && botExists(record.botId))
      })
    ]
    const removals = await this.deps.removals.list()
    const records = await this.deps.store.list()
    if (this.stopped) {
      return
    }
    const leaving = new Set(removals.map(({ account }) => account))
    for (const record of records) {
      // The file is shared by profiles: a bot unknown here may be another profile's.
      if (this.deps.botExists(record.botId)) {
        this.follow(record, leaving.has(record.account))
      }
    }
    for (const removal of removals) {
      const record = records.find(({ account }) => account === removal.account)
      void this.remove(record ?? { ...removal, app: '' }).catch(warnNotRemoved)
    }
  }

  stop(): void {
    this.stopped = true
    this.stops.splice(0).forEach((stop) => stop())
    this.cut(() => true)
  }

  list(): ChatAppAccountStatus[] {
    return [...this.lines.values()].map(({ record, status }) => {
      const { login: _login, halted: _halted, ...shown } = record
      return { ...shown, ...status }
    })
  }

  /** The account's open connection, or null while there is none. */
  connection(account: string): PluginChatConnection | null {
    return this.lines.get(account)?.connection ?? null
  }

  /** Saves the login only once it has connected. */
  connect(
    input: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'botId' | 'login'>
  ): Promise<ChatAppConnectResult> {
    return this.inOrder(input, () => this.prove({ ...input, account: randomUUID() }))
  }

  /** A new login for the same bot. If it does not work, the old one connects again. */
  async signInAgain(account: string, login: ChatLogin): Promise<ChatAppConnectResult> {
    const result = await this.change(account, (old) => {
      const { halted: _halted, ...record } = old.record
      return this.prove({ ...record, login }, old)
    })
    return result ?? { ok: false, reason: 'gone' }
  }

  /** The owner wants Orca to come back in, or not to wait for the next try. */
  async retry(account: string): Promise<void> {
    await this.change(account, async (line) => {
      if (!line.record.halted) {
        line.renew()
        return
      }
      const { halted: _halted, ...record } = line.record
      const next = this.createLine(record)
      // Before it is saved, so that whatever stops the account finds it.
      this.lines.set(account, next)
      try {
        await next.commit()
      } catch (error) {
        this.lines.set(account, line)
        throw error
      }
      next.run()
    })
  }

  /** Closes the connection and deletes the login and what the plugin saved for it. If that fails the
   *  account stays as `removing`, and this can be called again. */
  async disconnect(account: string): Promise<void> {
    const line = this.lines.get(account)
    if (line) {
      await this.remove(line.record)
    }
  }

  forgetBot(botId: string): Promise<void> {
    return this.forget((record) => record.botId === botId)
  }

  /** From the file too: an account of a deleted bot has no line. */
  private async forget(matches: (record: ChatAppAccount) => boolean): Promise<void> {
    this.cut(matches, true)
    // A login that is being saved right now is in the file afterwards.
    await Promise.all(this.queues.values())
    const saved = await this.deps.store.list().catch((error: unknown) => {
      warnNotRemoved(error)
      return []
    })
    const known = [...saved, ...[...this.lines.values()].map((line) => line.record)]
    const records = new Map(known.filter(matches).map((record) => [record.account, record]))
    for (const record of records.values()) {
      await this.remove(record).catch(warnNotRemoved)
    }
  }

  private cut(matches: (record: ChatAppAccount) => boolean, leaving = false): void {
    for (const line of [...this.lines.values(), ...this.tries]) {
      if (matches(line.record)) {
        void line.stop(leaving)
      }
    }
  }

  private remove(record: Pick<ChatAppAccount, 'account' | 'pluginKey' | 'app'>): Promise<void> {
    const { account } = record
    this.cut((other) => other.account === account, true)
    return this.inOrder(record, async () => {
      await this.lines.get(account)?.stop(true)
      await this.erase(record)
      this.lines.delete(account)
      this.deps.onStateChanged?.()
    })
  }

  /** The note comes first and goes last; the next start finishes what it still finds. */
  private async erase({ account, pluginKey }: ChatAppRemoval): Promise<void> {
    const { store, removals, clearPluginData } = this.deps
    await removals.begin({ account, pluginKey }).catch(warnNotRemoved)
    const steps = await Promise.allSettled([
      store.delete(account),
      (async () => clearPluginData(pluginKey, account))()
    ])
    const failed = steps.find((step) => step.status === 'rejected')
    if (failed) {
      throw failed.reason
    }
    await removals.finish(account)
  }

  /** Connects with a login and takes it over, or leaves everything as it was. */
  private async prove(record: ChatAppAccount, old?: ChatAppLine): Promise<ChatAppConnectResult> {
    const { account, pluginKey, app, botId, login } = record
    if (this.stopped || !this.deps.botExists(botId)) {
      return { ok: false, reason: 'gone' }
    }
    if (!runningChatApp(pluginKey, app)) {
      return { ok: false, reason: 'plugin-stopped' }
    }
    const others = [...this.lines.values()]
      .map((line) => line.record)
      .filter(
        (other) => other.pluginKey === pluginKey && other.app === app && other.account !== account
      )
    // Before connecting: the app could throw out the account that already uses this login.
    if (others.some((other) => isDeepStrictEqual(other.login, login))) {
      return { ok: false, reason: 'in-use' }
    }
    const line = this.createLine(record)
    this.tries.add(line)
    let taken = false
    try {
      await old?.stop()
      const end = await line.tryOnce()
      if (line.isStopped) {
        return { ok: false, reason: 'gone' }
      }
      if (end) {
        const reason = end.state === 'disconnected' ? 'failed' : end.state
        return { ok: false, reason, ...(end.text === undefined ? {} : { text: end.text }) }
      }
      const { me, server } = line.record
      if (others.some((other) => other.me?.id === me?.id && other.server === server)) {
        return { ok: false, reason: 'in-use' }
      }
      await line.commit()
      taken = true
      this.lines.set(account, line)
      line.run()
      this.deps.onStateChanged?.()
      return line.isStopped ? { ok: false, reason: 'gone' } : { ok: true, account }
    } finally {
      this.tries.delete(line)
      if (!taken) {
        await this.undo(line, old)
      }
    }
  }

  private async undo(line: ChatAppLine, old: ChatAppLine | undefined): Promise<void> {
    const cut = line.isStopped
    await line.stop()
    if (!old) {
      await this.erase(line.record).catch(warnNotRemoved)
    } else if (!cut) {
      this.follow(old.record)
    }
  }

  private follow(record: ChatAppAccount, leaving = false): void {
    const line = this.createLine(record)
    this.lines.set(record.account, line)
    if (leaving) {
      void line.stop(true)
    } else {
      line.run()
    }
    this.deps.onStateChanged?.()
  }

  private createLine(record: ChatAppAccount): ChatAppLine {
    return new ChatAppLine(record, {
      plugin: runningChatApp,
      received: this.deps.received,
      save: (changed) => this.deps.store.save(changed),
      log: logChatApp,
      onStatus: () => this.deps.onStateChanged?.()
    })
  }

  /** Undefined when the account is gone, or was stopped while this waited. */
  private async change<T>(
    account: string,
    operation: (line: ChatAppLine) => Promise<T>
  ): Promise<T | undefined> {
    const found = this.lines.get(account)
    return (
      found &&
      this.inOrder(found.record, async () => {
        const line = this.lines.get(account)
        return line && !line.isStopped ? operation(line) : undefined
      })
    )
  }

  private inOrder<T>(
    { pluginKey, app }: Pick<ChatAppAccount, 'pluginKey' | 'app'>,
    operation: () => Promise<T>
  ): Promise<T> {
    return runKeyedSerializedOperation(this.queues, `${pluginKey}:${app}`, operation)
  }
}

function warnNotRemoved(error: unknown): void {
  console.warn('[chat-apps] an account is not removed completely yet', errorMessage(error))
}
