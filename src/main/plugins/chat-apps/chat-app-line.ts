import { isDeepStrictEqual } from 'node:util'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { errorMessage } from '#shared/errors/error-message'
import {
  cutOwnerText,
  type ChatIncoming,
  type ChatRefusal
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import {
  ALWAYS_RESTART_BACKOFF_MS,
  ALWAYS_RESTART_HEALTHY_MS
} from '../workers/worker-supervision/plugin-supervisor'
import type { ChatAppAccount, ChatAppHalt } from './chat-app-account-store'
import type { RunningChatApp } from './chat-app-plugin-slot'

/** At once after the first loss, then longer and longer; the last pause repeats without end. */
const PAUSES_MS = [0, ...ALWAYS_RESTART_BACKOFF_MS]
/** After a connect that hung until Orca had to end the plugin, and with it its other accounts. */
const HANG_PAUSES_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000]

export type ChatAppLineState =
  | 'plugin-stopped'
  | 'connecting'
  | 'connected'
  | 'waiting'
  | ChatAppHalt['state']

export type ChatAppLineStatus = {
  state: ChatAppLineState
  /** For the owner: what the plugin said, or why it did not connect. */
  text?: string
  /** Messages since Orca started that it could not read, and the last one of them. */
  refused?: ChatRefusal & { count: number }
}

/** Why a connection ended or did not come up. */
export type ChatAppEnd = { state: 'disconnected'; text?: string } | ChatAppHalt

export type ChatAppLineDeps = {
  plugin: (pluginKey: string, app: string) => RunningChatApp | null
  received: (record: ChatAppAccount, message: ChatIncoming) => Promise<void>
  /** Keeps what changed on the record: who the bot is, or that Orca must stay out. */
  save: (record: ChatAppAccount) => Promise<void>
  log: (pluginKey: string, line: string) => void
  onStatus: () => void
}

type Opened = { connection: PluginChatConnection; over: Promise<ChatAppEnd> }

/**
 * One account's line to its chat app. There is never more than one connection: the next one starts
 * after the last one is closed. A line that halted or was stopped stays so; the keeper makes a new one.
 */
export class ChatAppLine {
  status: ChatAppLineStatus
  /** Proven by `tryOnce`, and taken over by `run`. */
  private first: Opened | null = null
  private live: PluginChatConnection | null = null
  private stopped = false
  private failures = 0
  /** Connects in a row that took the whole plugin down. */
  private hangs = 0
  /** Ends whatever the line does now: a wait, a connect, a connection. */
  private round = new AbortController()
  private pluginChange = Promise.withResolvers<void>()
  private running: Promise<void> = Promise.resolve()

  constructor(
    public record: ChatAppAccount,
    private readonly deps: ChatAppLineDeps
  ) {
    this.status = record.halted ?? { state: 'connecting' }
  }

  /** The open connection, or null. */
  get connection(): PluginChatConnection | null {
    return this.live
  }

  /** One try with a login nobody has proven yet; null when it worked. No message comes in before
   *  `run`. */
  async tryOnce(): Promise<ChatAppEnd | null> {
    const result = await this.open()
    if (!('connection' in result)) {
      return result
    }
    this.first = result
    return null
  }

  run(): void {
    if (!this.record.halted) {
      this.running = this.keepOpen()
    }
  }

  /** The owner does not want to wait: a connection is replaced, a pause ends. */
  renew(): void {
    this.failures = 0
    this.hangs = 0
    this.interrupt()
  }

  /** The same, but a login that hangs sits out its pause: the plugin's other accounts pay for it. */
  computerWokeUp(): void {
    if (this.hangs === 0) {
      this.renew()
    }
  }

  pluginsChanged(): void {
    const { resolve } = this.pluginChange
    this.pluginChange = Promise.withResolvers<void>()
    resolve()
  }

  /** Resolves once its connection is closed. */
  async stop(): Promise<void> {
    this.stopped = true
    this.interrupt()
    await this.running
    await this.first?.connection.close()
  }

  private interrupt(): void {
    this.round.abort()
    this.pluginsChanged()
  }

  private async keepOpen(): Promise<void> {
    while (!this.stopped) {
      const result = this.first ?? (await this.open())
      this.first = null
      const end = 'connection' in result ? await this.hold(result) : result
      if (this.stopped) {
        return
      }
      if (end.state !== 'disconnected') {
        await this.halt(end)
        return
      }
      if (!this.round.signal.aborted) {
        await this.pause(end.text)
      }
    }
  }

  private async hold({ connection, over }: Opened): Promise<ChatAppEnd> {
    const since = performance.now()
    if (!this.stopped) {
      this.live = connection
      // What the plugin said while connecting still stands.
      this.show({ ...this.status, state: 'connected' })
      connection.start()
    }
    const end = await over
    this.live = null
    this.show({ state: 'connecting' })
    if (performance.now() - since >= ALWAYS_RESTART_HEALTHY_MS) {
      this.failures = 0
    }
    await connection.close()
    return end
  }

  private async open(): Promise<Opened | ChatAppEnd> {
    if (!this.stopped) {
      this.round = new AbortController()
    }
    const { signal } = this.round
    const plugin = await this.runningPlugin(signal)
    if (!plugin) {
      return { state: 'disconnected' }
    }
    this.show({ state: 'connecting' })
    const over = Promise.withResolvers<ChatAppEnd>()
    signal.addEventListener('abort', () => over.resolve({ state: 'disconnected' }), { once: true })
    // An object, as the listener fills it in later.
    const said: { end?: ChatAppEnd } = {}
    const { account, app, login } = this.record
    try {
      const connection = await plugin.chat.connect({
        app,
        account,
        login,
        secretKeys: plugin.secretKeys(Object.keys(login)),
        signal,
        listener: {
          received: (message) => this.deps.received(this.record, message),
          refused: (refusal) => {
            const count = (this.status.refused?.count ?? 0) + 1
            this.show({ ...this.status, refused: { ...refusal, count } })
          },
          status: ({ state, text }) => {
            if (state === 'ok') {
              this.show({ ...this.status, text })
            } else {
              const end = { state, text }
              said.end ??= end
              over.resolve(end)
            }
          },
          ended: (reason) => {
            this.log(reason)
            over.resolve({ state: 'disconnected' })
          }
        }
      })
      const end = said.end ?? (await this.meet(connection))
      if (end) {
        await connection.close()
        return end
      }
      this.hangs = 0
      return { connection, over: over.promise }
    } catch (error) {
      // Why reported first: a wrong login is said by `status`, and only then does `connect` throw.
      return said.end ?? this.connectFailed(plugin, signal, error)
    }
  }

  private connectFailed(plugin: RunningChatApp, signal: AbortSignal, error: unknown): ChatAppEnd {
    const code = error instanceof Error && 'code' in error ? error.code : null
    if (code === 'unavailable') {
      return { state: 'disconnected' }
    }
    const { pluginKey, app } = this.record
    if (code === 'timeout' && this.deps.plugin(pluginKey, app)?.chat !== plugin.chat) {
      this.hangs += 1
    }
    if (!signal.aborted) {
      this.log(`did not connect: ${errorMessage(error)}`)
    }
    return { state: 'disconnected', text: cutOwnerText(errorMessage(error)) }
  }

  /** Remembers who the account is, or says that it is suddenly somebody else. */
  private async meet({ me, server }: PluginChatConnection): Promise<ChatAppHalt | null> {
    const known = this.record
    if (known.me && (known.me.id !== me.id || known.server !== server)) {
      return { state: 'other-bot', text: me.name ?? me.id }
    }
    if (known.me?.id !== me.id || known.me.name !== me.name) {
      this.record = { ...known, me: { id: me.id, name: me.name }, server }
      if (known.me) {
        await this.save()
      }
    }
    return null
  }

  private async runningPlugin(signal: AbortSignal): Promise<RunningChatApp | null> {
    while (!signal.aborted) {
      const plugin = this.deps.plugin(this.record.pluginKey, this.record.app)
      if (plugin) {
        return plugin
      }
      this.show({ state: 'plugin-stopped' })
      await this.pluginChange.promise
    }
    return null
  }

  private async halt(end: ChatAppHalt): Promise<void> {
    this.record = { ...this.record, halted: end }
    this.show(end)
    this.log(`${end.state}, waiting for the owner`)
    await this.save()
  }

  private async pause(text: string | undefined): Promise<void> {
    const [pauses, step] =
      this.hangs > 0 ? [HANG_PAUSES_MS, this.hangs - 1] : [PAUSES_MS, this.failures]
    const ms = pauses[Math.min(step, pauses.length - 1)]!
    this.failures += 1
    if (ms > 0) {
      this.show({ state: 'waiting', text })
      await delayUnlessAborted(ms, this.round.signal)
    }
  }

  /** A full disk must not cut the line; it is asked again after the next restart. */
  private async save(): Promise<void> {
    await this.deps
      .save(this.record)
      .catch((error: unknown) => this.log(`could not be saved: ${errorMessage(error)}`))
  }

  private show(status: ChatAppLineStatus): void {
    const { refused } = this.status
    const next = { ...(refused ? { refused } : {}), ...status }
    if (!isDeepStrictEqual(this.status, next)) {
      this.status = next
      this.deps.onStatus()
    }
  }

  private log(line: string): void {
    this.deps.log(this.record.pluginKey, `${this.record.app}: ${line}`)
  }
}
