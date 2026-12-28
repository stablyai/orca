import { isDeepStrictEqual } from 'node:util'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { errorMessage } from '#shared/errors/error-message'
import type { ChatIncoming, ChatRefusal } from '#shared/plugins/workers/plugin-chat-protocol'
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
  | 'removing'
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
  private leaving = false
  /** Until `run` nothing is saved: the login may be a wrong one. */
  private proven = false
  private unsaved = false
  private halting: Promise<void> | null = null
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

  get isStopped(): boolean {
    return this.stopped
  }

  /** The only place that saves an account. */
  async commit(): Promise<void> {
    await this.deps.save(this.record)
    this.unsaved = false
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
    this.proven = true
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

  /** From now on nothing connects and nothing new is saved. Resolves once its connection is closed. */
  async stop(leaving = false): Promise<void> {
    this.stopped = true
    if (leaving) {
      this.show({ state: 'removing' })
      this.leaving = true
    }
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
      if (this.unsaved) {
        await this.save()
      }
    }
    const end = await over
    this.live = null
    if (end.state === 'disconnected') {
      this.show({ state: 'connecting' })
    }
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
            } else if (!said.end && !signal.aborted) {
              said.end = this.accept({ state, text })
              over.resolve(said.end)
            }
          },
          ended: (reason) => {
            this.log(reason)
            over.resolve({ state: 'disconnected' })
          }
        }
      })
      const end = said.end ?? this.meet(connection)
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
    if (!signal.aborted) {
      const hung = code === 'timeout' && this.deps.plugin(pluginKey, app)?.chat !== plugin.chat
      this.hangs = hung ? this.hangs + 1 : 0
      this.log(`did not connect: ${errorMessage(error)}`)
    }
    return { state: 'disconnected', text: errorMessage(error) }
  }

  /** Remembers who the account is, or says that it is suddenly somebody else. */
  private meet({ me, server }: PluginChatConnection): ChatAppEnd | null {
    const known = this.record
    if (known.me && (known.me.id !== me.id || known.server !== server)) {
      return this.accept({ state: 'other-bot', text: me.name ?? me.id })
    }
    if (known.me?.id !== me.id || known.me.name !== me.name) {
      this.record = { ...known, me: { id: me.id, name: me.name }, server }
      this.unsaved = true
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

  /** Saves a halt at once: closing takes a while, and Orca may quit meanwhile. */
  private accept(end: ChatAppEnd): ChatAppEnd {
    if (this.proven && end.state !== 'disconnected') {
      void this.halt(end)
    }
    return end
  }

  private halt(end: ChatAppHalt): Promise<void> {
    this.halting ??= (async () => {
      this.record = { ...this.record, halted: end }
      this.show(end)
      this.log(`${end.state}, waiting for the owner`)
      await this.save()
    })()
    return this.halting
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
    await this.commit().catch((error: unknown) =>
      this.log(`could not be saved: ${errorMessage(error)}`)
    )
  }

  private show(status: ChatAppLineStatus): void {
    if (this.leaving) {
      return
    }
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
