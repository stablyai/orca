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
import { logChatApp, onChatAppPluginsChanged, runningChatApp } from './chat-app-plugin-slot'

export type ChatAppConnectionKeeperDeps = {
  store: ChatAppAccountStore
  botExists: (botId: string) => boolean
  /** Resolves once Orca decided on the message and saved what it needs; only then is it confirmed. */
  received: (account: ChatAppAccount, message: ChatIncoming) => Promise<void>
  /** Deletes what the plugin saved under an account. */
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

/** Keeps every account of a chat app plugin connected, on this computer. */
export class ChatAppConnectionKeeper implements LocalConnectorHostService {
  private readonly lines = new Map<string, ChatAppLine>()
  /** What the owner does with one account, one after the other. */
  private readonly queues = new Map<string, Promise<void>>()
  private stops: (() => void)[] = []
  private stopped = false

  constructor(private readonly deps: ChatAppConnectionKeeperDeps) {}

  async start(): Promise<void> {
    const records = await this.deps.store.list()
    if (this.stopped) {
      return
    }
    this.stops = [
      onChatAppPluginsChanged(() => this.lines.forEach((line) => line.pluginsChanged())),
      onSystemResume(() => this.lines.forEach((line) => line.computerWokeUp())),
      onPluginRemoved((pluginKey) => void this.forget((record) => record.pluginKey === pluginKey))
    ]
    for (const record of records) {
      // The file is shared by profiles: a bot unknown here may be another profile's.
      if (this.deps.botExists(record.botId)) {
        this.follow(record)
      }
    }
  }

  stop(): void {
    this.stopped = true
    this.stops.splice(0).forEach((stop) => stop())
    this.lines.forEach((line) => void line.stop())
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
    // One after the other for each app, so that two windows cannot connect the same login twice.
    return this.inOrder(`${input.pluginKey}:${input.app}`, async () => {
      const record = { ...input, account: randomUUID() }
      const result = await this.prove(record)
      if (!result.ok) {
        this.deps.clearPluginData(record.pluginKey, record.account)
      }
      return result
    })
  }

  /** A new login for the same bot. The old one stays until the new one has connected. */
  signInAgain(account: string, login: ChatLogin): Promise<ChatAppConnectResult> {
    return this.inOrder(account, async () => {
      const old = this.lines.get(account)
      if (!old) {
        return { ok: false, reason: 'gone' }
      }
      await old.stop()
      const { halted: _halted, ...record } = old.record
      const result = await this.prove({ ...record, login })
      if (!result.ok && !this.stopped) {
        this.follow(old.record)
      }
      return result
    })
  }

  /** The owner wants Orca to come back in, or not to wait for the next try. */
  retry(account: string): Promise<void> {
    return this.inOrder(account, async () => {
      const line = this.lines.get(account)
      if (!line?.record.halted) {
        line?.renew()
        return
      }
      const { halted: _halted, ...record } = line.record
      await this.deps.store.save(record)
      this.follow(record)
    })
  }

  /** Closes the connection and deletes the login and what the plugin saved for it. */
  disconnect(account: string): Promise<void> {
    return this.inOrder(account, async () => {
      const line = this.lines.get(account)
      if (!line) {
        return
      }
      await line.stop()
      await this.deps.store.delete(account)
      this.lines.delete(account)
      this.deps.clearPluginData(line.record.pluginKey, account)
      this.deps.onStateChanged?.()
    })
  }

  forgetBot(botId: string): Promise<void> {
    return this.forget((record) => record.botId === botId)
  }

  private async forget(matches: (record: ChatAppAccount) => boolean): Promise<void> {
    const accounts = [...this.lines.values()].map((line) => line.record).filter(matches)
    for (const { account } of accounts) {
      await this.disconnect(account).catch((error: unknown) =>
        console.warn('[chat-apps] could not forget an account', errorMessage(error))
      )
    }
  }

  private async prove(record: ChatAppAccount): Promise<ChatAppConnectResult> {
    if (!runningChatApp(record.pluginKey, record.app)) {
      return { ok: false, reason: 'plugin-stopped' }
    }
    const others = [...this.lines.values()]
      .map((line) => line.record)
      .filter(
        ({ pluginKey, app, account }) =>
          pluginKey === record.pluginKey && app === record.app && account !== record.account
      )
    // Before connecting: the app could throw out the account that already uses this login.
    if (others.some((other) => isDeepStrictEqual(other.login, record.login))) {
      return { ok: false, reason: 'in-use' }
    }
    const line = this.createLine(record)
    const refuse = async (
      reason: Extract<ChatAppConnectResult, { ok: false }>['reason'],
      text?: string
    ): Promise<ChatAppConnectResult> => {
      await line.stop()
      return { ok: false, reason, ...(text === undefined ? {} : { text }) }
    }
    const end = await line.tryOnce()
    if (end) {
      return refuse(end.state === 'disconnected' ? 'failed' : end.state, end.text)
    }
    const { me, server } = line.record
    if (others.some((other) => other.me?.id === me?.id && other.server === server)) {
      return refuse('in-use')
    }
    if (this.stopped || !this.deps.botExists(record.botId)) {
      return refuse('gone')
    }
    try {
      await this.deps.store.save(line.record)
    } catch (error) {
      await line.stop()
      throw error
    }
    this.lines.set(record.account, line)
    line.run()
    this.deps.onStateChanged?.()
    return { ok: true, account: record.account }
  }

  private follow(record: ChatAppAccount): void {
    const line = this.createLine(record)
    this.lines.set(record.account, line)
    line.run()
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

  private inOrder<T>(account: string, operation: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.queues, account, operation)
  }
}
