import { randomUUID } from 'node:crypto'
import { errorMessage } from '#shared/errors/error-message'
import type { ChatLogin } from '#shared/plugins/workers/plugin-chat-protocol'
import type { LocalConnectorHostService } from '../../connector-cloud/local-connector-host-lifecycle'
import { onSystemResume } from '../../power/system-power-lifecycle'
import { onPluginRemoved } from '../installation/plugin-removal-events'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppAccount } from './chat-app-account-store'
import {
  ChatAppLine,
  type ChatAppConnectResult,
  type ChatAppLineDeps,
  type ChatAppLineStatus,
  type ChatAppRefusal
} from './chat-app-line'
import { logChatApp, onChatAppPluginsChanged, runningChatApp } from './chat-app-plugin-slot'

export type ChatAppConnectionKeeperDeps = Pick<
  ChatAppLineDeps,
  'store' | 'botExists' | 'received' | 'clearPluginData'
> & { onStateChanged?: () => void }

export type ChatAppAccountStatus = Omit<ChatAppAccount, 'login' | 'halted' | 'leaving'> &
  ChatAppLineStatus

/**
 * Keeps every account of a chat app plugin connected, on this computer. The file says what is wanted,
 * and one loop for each account (`ChatAppLine`) makes it so; what happens here only writes and wakes.
 */
export class ChatAppConnectionKeeper implements LocalConnectorHostService {
  private readonly lines = new Map<string, ChatAppLine>()
  private stops: (() => void)[] = []
  private stopped = false

  constructor(private readonly deps: ChatAppConnectionKeeperDeps) {}

  async start(): Promise<void> {
    const { store, botExists } = this.deps
    this.stops = [
      onChatAppPluginsChanged(() => this.lines.forEach((line) => line.pluginsChanged())),
      onSystemResume(() => this.lines.forEach((line) => line.computerWokeUp())),
      onPluginRemoved((pluginKey) =>
        this.remove((row) => row.pluginKey === pluginKey && botExists(row.botId)).catch(
          (error: unknown) => logChatApp(pluginKey, `not removed: ${errorMessage(error)}`)
        )
      )
    ]
    await store.change((rows) => rows)
    for (const row of Object.values(store.rows)) {
      // The file is shared by profiles: a bot unknown here may be another profile's.
      if (row.leaving || botExists(row.botId)) {
        this.follow(row)
      }
    }
  }

  stop(): void {
    this.stopped = true
    this.stops.splice(0).forEach((stop) => stop())
    this.lines.forEach((line) => line.stop())
  }

  list(): ChatAppAccountStatus[] {
    return [...this.lines.values()].flatMap(({ record, status }) => {
      // Who it is, is written with a proven login.
      if (!record?.me) {
        return []
      }
      const { login: _login, halted: _halted, leaving: _leaving, ...shown } = record
      return { ...shown, ...status }
    })
  }

  /** The account's open connection, or null while there is none. */
  connection(account: string): PluginChatConnection | null {
    return this.lines.get(account)?.live ?? null
  }

  /** The login is saved only once it has connected; until then there is a row without it. */
  async connect(
    input: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'botId' | 'login'>
  ): Promise<ChatAppConnectResult> {
    const refusal = this.refusal(input)
    if (refusal) {
      return refusal
    }
    const { login, ...rest } = input
    const row: ChatAppAccount = {
      ...rest,
      account: randomUUID(),
      login: {},
      halted: { state: 'signed-out' },
      leaving: 'unproven'
    }
    const line = this.createLine(row)
    // Before anything waits, so that the same login is not taken twice.
    const result = line.try(login)
    try {
      await this.deps.store.change((rows) => ({ ...rows, [row.account]: row }))
    } catch (error) {
      this.lines.delete(row.account)
      return { ok: false, reason: 'not-saved', text: errorMessage(error) }
    }
    this.run(row.account, line)
    return result
  }

  /** A new login for the same bot. The old one is closed meanwhile, and goes on if this one fails. */
  async signInAgain(account: string, login: ChatLogin): Promise<ChatAppConnectResult> {
    const line = this.lines.get(account)
    if (!line?.record || line.record.leaving) {
      return { ok: false, reason: 'gone' }
    }
    if (line.attempt) {
      return { ok: false, reason: 'busy' }
    }
    return this.refusal({ ...line.record, login }) ?? line.try(login)
  }

  /** The owner wants Orca to come back in, or not to wait for the next try. */
  async retry(account: string): Promise<void> {
    await this.lines.get(account)?.retry()
  }

  /** Done once it is written; the account then stays as `removing` until everything is deleted. */
  disconnect(account: string): Promise<void> {
    return this.remove((row) => row.account === account)
  }

  forgetBot(botId: string): Promise<void> {
    return this.remove((row) => row.botId === botId)
  }

  private async remove(matches: (row: ChatAppAccount) => boolean): Promise<void> {
    const { store } = this.deps
    await store.change((rows) => {
      const left = Object.values(rows).filter(matches)
      const next = { ...rows }
      for (const row of left) {
        next[row.account] = { halted: { state: 'signed-out' }, ...row, leaving: 'removed' }
      }
      return left.length > 0 ? next : rows
    })
    for (const row of Object.values(store.rows).filter(({ leaving }) => leaving === 'removed')) {
      this.follow(row)
    }
    this.lines.forEach((line) => {
      if (!line.record || line.record.leaving === 'removed') {
        line.interrupt()
      }
    })
    this.deps.onStateChanged?.()
  }

  /** What is known without connecting. */
  private refusal(
    input: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'botId' | 'login'> & { account?: string }
  ): ChatAppRefusal | null {
    const { pluginKey, app, botId, login } = input
    if (this.stopped || !this.deps.botExists(botId)) {
      return { ok: false, reason: 'gone' }
    }
    if (!runningChatApp(pluginKey, app)) {
      return { ok: false, reason: 'plugin-stopped' }
    }
    // The app could throw out the account that already uses this login.
    const used = [...this.lines.values()].some(
      (line) =>
        line.key.account !== input.account &&
        line.key.pluginKey === pluginKey &&
        line.key.app === app &&
        line.uses(login)
    )
    return used ? { ok: false, reason: 'in-use' } : null
  }

  private follow(row: ChatAppAccount): void {
    if (!this.lines.has(row.account)) {
      this.run(row.account, this.createLine(row))
    }
  }

  private run(account: string, line: ChatAppLine): void {
    if (this.stopped) {
      line.stop()
    }
    void line.run().then(() => {
      if (!this.stopped) {
        this.lines.delete(account)
        this.deps.onStateChanged?.()
      }
    })
    this.deps.onStateChanged?.()
  }

  private createLine(row: ChatAppAccount): ChatAppLine {
    const line = new ChatAppLine(row, {
      ...this.deps,
      plugin: runningChatApp,
      thrownOut: (account, since) => this.lines.get(account)?.excuse(since),
      log: logChatApp,
      onStatus: () => this.deps.onStateChanged?.()
    })
    this.lines.set(row.account, line)
    return line
  }
}
