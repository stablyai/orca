import { isDeepStrictEqual } from 'node:util'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { errorMessage } from '#shared/errors/error-message'
import type {
  ChatIncoming,
  ChatLogin,
  ChatRefusal
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import {
  ALWAYS_RESTART_BACKOFF_MS,
  ALWAYS_RESTART_HEALTHY_MS
} from '../workers/worker-supervision/plugin-supervisor'
import type { ChatAppAccount, ChatAppAccountStore, ChatAppHalt } from './chat-app-account-store'
import type { RunningChatApp } from './chat-app-plugin-slot'

/** At once after the first loss, then longer and longer; the last pause repeats without end. */
const PAUSES_MS = [0, ...ALWAYS_RESTART_BACKOFF_MS]
/** After a connect that hung until Orca had to end the plugin, and with it its other accounts. */
const HANG_PAUSES_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000]
/** How long an app may take to throw out a connection because of another one. */
const THROWN_OUT_MS = 10_000

export type ChatAppLineStatus = {
  state:
    | 'plugin-stopped'
    | 'connecting'
    | 'connected'
    | 'waiting'
    | 'removing'
    | ChatAppHalt['state']
  /** For the owner: what the plugin said, or why it did not connect. */
  text?: string
  /** Messages since Orca started that it could not read, and the last one of them. */
  refused?: ChatRefusal & { count: number }
}

export type ChatAppRefusal = {
  ok: false
  reason:
    | ChatAppHalt['state']
    | 'failed'
    | 'plugin-stopped'
    | 'in-use'
    | 'busy'
    | 'not-saved'
    | 'gone'
  text?: string
}
export type ChatAppConnectResult = { ok: true; account: string } | ChatAppRefusal

/** Why a connection ended or did not come up. */
type ChatAppEnd = { state: 'disconnected'; text?: string } | ChatAppHalt
const LOST: ChatAppEnd = { state: 'disconnected' }

/** A login that nobody has proven yet. */
type Attempt = {
  login: ChatLogin
  since: number
  settle: (result: ChatAppConnectResult) => void
  refusal?: ChatAppRefusal
  /** The other account that is the same one in the chat app. */
  twin?: string
}

export type ChatAppLineDeps = {
  store: ChatAppAccountStore
  plugin: (pluginKey: string, app: string) => RunningChatApp | null
  botExists: (botId: string) => boolean
  received: (record: ChatAppAccount, message: ChatIncoming) => Promise<void>
  clearPluginData: (pluginKey: string, account: string) => void
  /** An app may throw out the connection of `account` because the same one connected again. */
  thrownOut: (account: string, since: number) => void
  log: (pluginKey: string, line: string) => void
  onStatus: () => void
}

/**
 * One account and its loop. The loop alone opens, closes, and saves a proven login; each turn looks at
 * what the file and the owner want now. Everybody else changes that and interrupts the turn.
 */
export class ChatAppLine {
  private shown: ChatAppLineStatus = { state: 'connecting' }
  /** The open connection. */
  live: PluginChatConnection | null = null
  attempt: Attempt | null = null
  /** As in the file, but also when it could not be saved. */
  private halted: ChatAppHalt | null
  private haltedAt = -Infinity
  private excusedUntil = -Infinity
  private stopped = false
  private failures = 0
  /** Connects in a row that took the whole plugin down. */
  private hangs = 0
  private turn = new AbortController()

  constructor(
    readonly key: Pick<ChatAppAccount, 'account' | 'pluginKey' | 'app'>,
    private readonly deps: ChatAppLineDeps
  ) {
    this.halted = this.record?.halted ?? null
  }

  /** What the file says; undefined once the account is gone. */
  get record(): ChatAppAccount | undefined {
    return this.deps.store.rows[this.key.account]
  }

  get status(): ChatAppLineStatus {
    return this.record?.leaving ? { ...this.shown, state: 'removing' } : this.shown
  }

  uses(login: ChatLogin): boolean {
    return [this.record?.login, this.attempt?.login].some((used) => isDeepStrictEqual(used, login))
  }

  try(login: ChatLogin): Promise<ChatAppConnectResult> {
    const { promise, resolve } = Promise.withResolvers<ChatAppConnectResult>()
    this.attempt = { login, since: performance.now(), settle: resolve }
    this.interrupt()
    return promise
  }

  /** The owner wants Orca to come back in, or not to wait for the next try. */
  async retry(): Promise<void> {
    // From memory: the halt may still be on its way to the file.
    if (this.halted) {
      await this.deps.store.update(this.key.account, { halted: undefined })
    }
    this.halted = null
    this.hangs = 0
    this.computerWokeUp()
  }

  /** A login that hangs sits out its pause: the plugin's other accounts pay for each try. */
  computerWokeUp(): void {
    if (this.hangs === 0 && !this.attempt) {
      this.failures = 0
      this.interrupt()
    }
  }

  pluginsChanged(): void {
    if (this.shown.state === 'plugin-stopped') {
      this.interrupt()
    }
  }

  /** Another login of the same account connected at `since` and was refused. */
  excuse(since: number): void {
    this.excusedUntil = performance.now() + THROWN_OUT_MS
    if (this.halted?.state === 'blocked' && this.haltedAt >= since) {
      void this.retry().catch((error: unknown) => this.log(errorMessage(error)))
    }
  }

  interrupt(): void {
    this.turn.abort()
  }

  stop(): void {
    this.stopped = true
    this.interrupt()
  }

  /** Until the account is gone or Orca quits. */
  async run(): Promise<void> {
    while (!this.stopped && this.record) {
      this.turn = new AbortController()
      const { record, attempt } = this
      const plugin = this.deps.plugin(record.pluginKey, record.app)
      if (record.leaving && !(attempt && record.leaving === 'unproven')) {
        this.refuse()
        await this.erase(record)
      } else if (this.halted && !attempt) {
        await this.wait(this.halted)
      } else if (!plugin) {
        this.refuse({ state: 'plugin-stopped' })
        await this.wait({ state: 'plugin-stopped' })
      } else {
        const end = await this.connect(plugin, record, attempt)
        if (attempt && attempt === this.attempt) {
          this.refuse(end)
        } else if (end.state === 'disconnected') {
          await this.pause('waiting', end.text)
        }
      }
    }
    this.refuse()
  }

  /** One connection from its start to its end. */
  private async connect(
    plugin: RunningChatApp,
    record: ChatAppAccount,
    attempt: Attempt | null
  ): Promise<ChatAppEnd> {
    const { signal } = this.turn
    const login = attempt?.login ?? record.login
    // An object, as the listener fills it in later.
    const said: { end?: ChatAppEnd } = {}
    const over = Promise.withResolvers<void>()
    const finish = (end: ChatAppEnd): void => {
      said.end ??= end
      over.resolve()
    }
    signal.addEventListener('abort', () => finish(LOST), { once: true })
    this.show({ state: 'connecting' })
    const opening = plugin.chat
      .connect({
        app: record.app,
        account: record.account,
        login,
        secretKeys: plugin.secretKeys(Object.keys(login)),
        signal,
        listener: {
          received: (message) => this.deps.received(this.record ?? record, message),
          refused: (refusal) => {
            const count = (this.shown.refused?.count ?? 0) + 1
            this.show({ ...this.shown, refused: { ...refusal, count } })
          },
          status: ({ state, text }) => {
            if (state === 'ok') {
              this.show({ ...this.shown, text })
            } else {
              finish({ state, text })
            }
          },
          ended: (reason) => {
            this.log(reason)
            finish(LOST)
          }
        }
      })
      .catch((error: unknown) => {
        finish(this.connectFailed(plugin, attempt, error))
        return null
      })
    const connection = await Promise.race([opening, over.promise.then(() => null)])
    if (connection && !said.end) {
      const refused = await this.meet(connection, attempt)
      if (refused) {
        finish(refused)
      }
    }
    const since = performance.now()
    if (connection && !said.end) {
      this.hangs = 0
      this.live = connection
      // What the plugin said while connecting still stands.
      this.show({ ...this.shown, state: 'connected' })
      connection.start()
    }
    if (attempt && attempt !== this.attempt) {
      attempt.settle({ ok: true, account: record.account })
    }
    await over.promise
    this.live = null
    let end = said.end ?? LOST
    if (end.state === 'blocked' && performance.now() < this.excusedUntil) {
      end = { state: 'disconnected', text: end.text }
    }
    if (end.state === 'disconnected') {
      this.show({ state: 'connecting' })
    } else if (!attempt || attempt !== this.attempt) {
      // Before closing, which takes a while: Orca may quit meanwhile.
      await this.halt(end)
    }
    if (connection && performance.now() - since >= ALWAYS_RESTART_HEALTHY_MS) {
      this.failures = 0
    }
    // Also one that came up after its end.
    await (await opening)?.close()
    return end
  }

  private connectFailed(
    plugin: RunningChatApp,
    attempt: Attempt | null,
    error: unknown
  ): ChatAppEnd {
    const code = error instanceof Error && 'code' in error ? error.code : null
    if (code === 'unavailable') {
      return LOST
    }
    const { pluginKey, app } = this.key
    if (!this.turn.signal.aborted) {
      if (!attempt) {
        const hung = code === 'timeout' && this.deps.plugin(pluginKey, app)?.chat !== plugin.chat
        this.hangs = hung ? this.hangs + 1 : 0
      }
      this.log(`did not connect: ${errorMessage(error)}`)
    }
    return { state: 'disconnected', text: errorMessage(error) }
  }

  /** Who is it? Before the connection is started, so that no message of a wrong one is taken. */
  private async meet(
    { me: { id, name }, server }: PluginChatConnection,
    attempt: Attempt | null
  ): Promise<ChatAppEnd | null> {
    const known = this.record
    if (known?.me && (known.me.id !== id || known.server !== server)) {
      return { state: 'other-bot', text: name ?? id }
    }
    const who = { me: { id, name }, server }
    if (attempt) {
      return (await this.prove(attempt, who)) ? null : LOST
    }
    if (known?.me?.name !== name) {
      await this.save(who)
    }
    return null
  }

  /** Writes the login, unless the account left meanwhile or is connected already. */
  private async prove(
    attempt: Attempt,
    who: { me: NonNullable<ChatAppAccount['me']>; server: string | undefined }
  ): Promise<boolean> {
    const { account, pluginKey, app } = this.key
    const { store, botExists } = this.deps
    try {
      await store.change((rows) => {
        const row = rows[account]
        if (!row || row.leaving === 'removed' || !botExists(row.botId)) {
          attempt.refusal = { ok: false, reason: 'gone' }
          return rows
        }
        const twin = Object.values(rows).find(
          (other) =>
            other.account !== account &&
            other.pluginKey === pluginKey &&
            other.app === app &&
            other.server === who.server &&
            other.me?.id === who.me.id &&
            botExists(other.botId)
        )
        if (twin) {
          attempt.refusal = { ok: false, reason: 'in-use' }
          attempt.twin = twin.account
          return rows
        }
        const { halted: _halted, leaving: _leaving, ...rest } = row
        return { ...rows, [account]: { ...rest, ...who, login: attempt.login } }
      })
    } catch (error) {
      attempt.refusal = { ok: false, reason: 'not-saved', text: errorMessage(error) }
    }
    if (attempt.refusal) {
      return false
    }
    this.attempt = null
    this.halted = null
    this.failures = 0
    return true
  }

  /** Ends the attempt, if there is one, once nothing of it is open. */
  private refuse(end: ChatAppEnd | { state: 'plugin-stopped'; text?: string } = LOST): void {
    const { attempt, record } = this
    if (!attempt) {
      return
    }
    this.attempt = null
    if (attempt.twin) {
      this.deps.thrownOut(attempt.twin, attempt.since)
    }
    const gone = this.stopped || !record || record.leaving === 'removed'
    const reason = gone ? 'gone' : end.state === 'disconnected' ? 'failed' : end.state
    attempt.settle(attempt.refusal ?? { ok: false, reason, text: end.text })
  }

  private async halt(end: ChatAppHalt): Promise<void> {
    this.halted = end
    this.haltedAt = performance.now()
    this.show(end)
    this.log(`${end.state}, waiting for the owner`)
    await this.save({ halted: end })
  }

  /** The login goes last: while it is there, the next start finishes this. */
  private async erase({ account, pluginKey }: ChatAppAccount): Promise<void> {
    try {
      this.deps.clearPluginData(pluginKey, account)
      await this.deps.store.change(({ [account]: _erased, ...rest }) => rest)
    } catch (error) {
      this.log(`could not be removed: ${errorMessage(error)}`)
      await this.pause('removing', errorMessage(error))
    }
  }

  private async wait(status: ChatAppLineStatus): Promise<void> {
    const { signal } = this.turn
    const changed = new Promise((resolve) =>
      signal.addEventListener('abort', resolve, { once: true })
    )
    this.show(status)
    await changed
  }

  private async pause(state: 'waiting' | 'removing', text: string | undefined): Promise<void> {
    if (this.turn.signal.aborted) {
      return
    }
    const [pauses, step] =
      this.hangs > 0 ? [HANG_PAUSES_MS, this.hangs - 1] : [PAUSES_MS, this.failures]
    const ms = pauses[Math.min(step, pauses.length - 1)]!
    this.failures += 1
    if (ms > 0) {
      this.show({ state, text })
      await delayUnlessAborted(ms, this.turn.signal)
    }
  }

  /** A full disk must not cut the line; it is asked again after the next restart. */
  private async save(patch: Partial<ChatAppAccount>): Promise<void> {
    await this.deps.store
      .update(this.key.account, patch)
      .catch((error: unknown) => this.log(`could not be saved: ${errorMessage(error)}`))
  }

  private show(status: ChatAppLineStatus): void {
    const { refused } = this.shown
    const next = { ...(refused ? { refused } : {}), ...status }
    if (!isDeepStrictEqual(this.shown, next)) {
      this.shown = next
      this.deps.onStatus()
    }
  }

  private log(line: string): void {
    this.deps.log(this.key.pluginKey, `${this.key.app}: ${line}`)
  }
}
