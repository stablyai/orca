import { isDeepStrictEqual } from 'node:util'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import type {
  ConnectorPluginAccountState,
  ConnectorPluginRefusal
} from '#shared/connector-bot-plugin-contract'
import { pluginAccountId } from '#shared/connectors/plugin-chat-accounts'
import { errorMessage } from '#shared/errors/error-message'
import type {
  ChatIncoming,
  ChatLogin,
  ChatPress,
  ChatPressed,
  ChatRefusal,
  ChatSeen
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

export type ChatAppLineStatus = {
  state: ConnectorPluginAccountState
  /** For the owner: what the plugin said, or why it did not connect. */
  text?: string
  /** Messages since Orca started that it could not read, and the last one of them. */
  refused?: ChatRefusal & { count: number }
}

export type ChatAppRefusal = {
  ok: false
  reason: ConnectorPluginRefusal['reason']
  text?: string
}

/** For the owner. Only what the plugin said has a message; the rest is Orca's own and has its words
 *  where it is shown. */
export function listedRefusal({ reason, text }: ChatAppRefusal): ConnectorPluginRefusal {
  const said = reason === 'signed-out' || reason === 'blocked' || reason === 'failed'
  return { status: 'refused', reason, ...(said && text ? { message: text } : {}) }
}

export type ChatAppConnectResult = { ok: true; account: string } | ChatAppRefusal

/** Why a connection ended or did not come up. */
type ChatAppEnd = { state: 'disconnected'; text?: string } | ChatAppHalt
const LOST: ChatAppEnd = { state: 'disconnected' }

/** A login that nobody has proven yet. */
type Attempt = {
  login: ChatLogin
  /** `pluginAccountId` of the listed account whose login was lost. */
  listedAs?: string
  /** For an account without one. */
  owner?: ChatAppAccount['owner']
  /** Nothing is saved once it fired. */
  signal?: AbortSignal
  settle: (result: ChatAppConnectResult) => void
  refusal?: ChatAppRefusal
}

export type ChatAppLineDeps = {
  store: ChatAppAccountStore
  plugin: (pluginKey: string, app: string) => RunningChatApp | null
  botExists: (botId: string) => boolean
  received: (record: ChatAppAccount, message: ChatIncoming) => Promise<void>
  moved: (record: ChatAppAccount, from: string, to: string) => Promise<void>
  grew: (record: ChatAppAccount, chat: ChatIncoming['chat'], hasGrown: boolean) => Promise<void>
  pressed: (record: ChatAppAccount, press: ChatPress) => Promise<ChatPressed>
  /** What Orca has of the account from before. */
  seen: (record: ChatAppAccount) => Promise<ChatSeen | undefined>
  /** Everything kept for the account, except its login. */
  clearData: (record: ChatAppAccount) => Promise<void>
  /** Whom the bot's record has for the account with that `pluginAccountId`; it outlives the login. */
  ownerOf: (botId: string, id: string) => ChatAppAccount['owner']
  /** The bot's record lists its accounts, and who may ask there, as the file does. */
  updateBot: (botId: string) => Promise<void>
  log: (pluginKey: string, line: string) => void
  onStatus: () => void
  /** The connection that answers go out on; null once it is over, and then it closes after this. */
  onLive: (record: ChatAppAccount, connection: PluginChatConnection | null) => Promise<void>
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
  /** The signal of the attempt that saved the login of now. */
  provenBy: AbortSignal | undefined
  /** What is open or opening; the row may have lost its login already. */
  private using: ChatLogin | null = null
  /** As in the file, but also when it could not be saved. */
  private halted: ChatAppHalt | null
  private stopped = false
  private failures = 0
  /** Connects in a row that took the whole plugin down. */
  private hangs = 0
  /** The version of the plugin that was tried last. */
  private version: string | undefined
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
    return [this.record?.login, this.attempt?.login, this.using].some((used) =>
      isDeepStrictEqual(used, login)
    )
  }

  try(
    attempt: Pick<Attempt, 'login' | 'listedAs' | 'owner' | 'signal'>
  ): Promise<ChatAppConnectResult> {
    const { promise, resolve } = Promise.withResolvers<ChatAppConnectResult>()
    this.attempt = { ...attempt, settle: resolve }
    this.interrupt()
    return promise
  }

  /** The owner wants Orca to come back in, or not to wait for the next try. */
  async retry(): Promise<void> {
    // From memory: the halt may still be on its way to the file.
    const { halted } = this
    if (halted) {
      await this.deps.store.update(this.key.account, { halted: undefined })
      // Halted anew meanwhile, or another retry was faster.
      if (this.halted !== halted) {
        return
      }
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

  /** A repaired plugin need not sit out the pauses of the broken one. */
  private isRepaired(): boolean {
    const version = this.deps.plugin(this.key.pluginKey, this.key.app)?.version
    if (!version || version === this.version) {
      return false
    }
    this.hangs = 0
    this.failures = 0
    return true
  }

  pluginsChanged(): void {
    const { state } = this.shown
    if (state === 'waiting' && this.isRepaired()) {
      this.interrupt()
    } else if (state === 'plugin-stopped' || state === 'blocked') {
      this.interrupt()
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
        await this.waitForRetry(this.halted, plugin)
      } else if (!plugin && attempt) {
        this.refuse({ state: 'plugin-stopped' })
      } else if (!plugin) {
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
    // Once it is saved its signal means nothing any more.
    const given = attempt?.signal
    given?.addEventListener('abort', () => attempt === this.attempt && finish(LOST), { once: true })
    this.show({ state: 'connecting' })
    this.using = login
    this.version = plugin.version
    const opening = this.deps
      .seen(record)
      .then((seen) =>
        plugin.chat.connect({
          app: record.app,
          account: record.account,
          login,
          seen,
          secretKeys: plugin.secretKeys(Object.keys(login)),
          signal: given ? AbortSignal.any([signal, given]) : signal,
          listener: {
            received: (message) => this.deps.received(this.record ?? record, message),
            moved: (from, to) => this.deps.moved(this.record ?? record, from, to),
            grew: (chat, hasGrown) => this.deps.grew(this.record ?? record, chat, hasGrown),
            pressed: (press) => this.deps.pressed(this.record ?? record, press),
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
      )
      .catch((error: unknown) => {
        finish(this.connectFailed(plugin, attempt, error))
        return null
      })
    const connection = await Promise.race([opening, over.promise.then(() => null)])
    if (connection && !said.end) {
      const refused = await this.meet(connection, plugin.name, attempt)
      if (refused) {
        finish(refused)
      }
    }
    const since = performance.now()
    // One for both calls: a first login has only now said who it is.
    const met = this.record ?? record
    if (connection && !said.end) {
      this.hangs = 0
      this.live = connection
      // What the plugin said while connecting still stands.
      this.show({ ...this.shown, state: 'connected' })
      connection.start()
      void this.deps.onLive(met, connection)
    }
    if (attempt && attempt !== this.attempt) {
      attempt.settle({ ok: true, account: record.account })
    }
    await over.promise
    if (this.live) {
      this.live = null
      await this.deps.onLive(met, null)
    }
    const end = said.end ?? LOST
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
    this.using = null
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
    return code === 'timeout' ? LOST : { state: 'disconnected', text: errorMessage(error) }
  }

  /** Who is it? Before the connection is started, so that no message of a wrong one is taken. */
  private async meet(
    { me: { id, name }, server }: PluginChatConnection,
    appName: string,
    attempt: Attempt | null
  ): Promise<ChatAppEnd | null> {
    const known = this.record
    const isOther = known?.me
      ? known.me.id !== id || known.server !== server
      : attempt?.listedAs !== undefined &&
        attempt.listedAs !== pluginAccountId({ ...this.key, server, me: { id } })
    if (isOther) {
      return { state: 'other-bot', text: name ?? id }
    }
    const who = { me: { id, name }, server, appName }
    if (attempt) {
      return (await this.prove(attempt, who)) ? null : LOST
    }
    if (known?.me?.name !== name || known?.appName !== appName) {
      await this.save(who)
      await this.updateBot()
    }
    return null
  }

  /** Writes the login, unless the account left meanwhile or is connected already. Until then only the
   *  attempt knows the login and its owner; the last look and the write are one step of the store. */
  private async prove(
    attempt: Attempt,
    who: Required<Pick<ChatAppAccount, 'me' | 'appName'>> & { server: string | undefined }
  ): Promise<boolean> {
    const { account, pluginKey, app } = this.key
    const { store, botExists } = this.deps
    try {
      await store.change((rows) => {
        const row = rows[account]
        const isOver = attempt.signal?.aborted || row?.leaving === 'removed'
        if (!row || isOver || !botExists(row.botId)) {
          attempt.refusal = { ok: false, reason: 'gone' }
          return rows
        }
        const twin = Object.values(rows).some(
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
          return rows
        }
        const { halted: _halted, leaving: _leaving, ...rest } = row
        const by = attempt.owner?.id === who.me.id ? undefined : attempt.owner
        // Also when it was added as if it were new.
        const id = pluginAccountId({ ...this.key, ...who })
        const owner = row.owner ?? this.deps.ownerOf(row.botId, id) ?? by
        return {
          ...rows,
          [account]: { ...rest, ...who, ...(owner ? { owner } : {}), login: attempt.login }
        }
      })
    } catch (error) {
      attempt.refusal = { ok: false, reason: 'not-saved', text: errorMessage(error) }
    }
    if (attempt.refusal) {
      return false
    }
    this.attempt = null
    // Before the next step of the store, which reads its file first.
    this.provenBy = attempt.signal
    this.halted = null
    this.failures = 0
    await this.updateBot()
    return true
  }

  /** What could not be written now is written at the next start. */
  private async updateBot(): Promise<void> {
    if (this.record) {
      await this.deps
        .updateBot(this.record.botId)
        .catch((error: unknown) => this.log(`could not be listed: ${errorMessage(error)}`))
    }
  }

  /** Ends the attempt, if there is one, once nothing of it is open. */
  private refuse(end: ChatAppEnd | { state: 'plugin-stopped'; text?: string } = LOST): void {
    const { attempt, record } = this
    if (!attempt) {
      return
    }
    this.attempt = null
    const isOver = this.stopped || attempt.signal?.aborted
    const gone = isOver || !record || record.leaving === 'removed'
    const reason = gone ? 'gone' : end.state === 'disconnected' ? 'failed' : end.state
    attempt.settle(attempt.refusal ?? { ok: false, reason, text: end.text })
  }

  private async halt(end: ChatAppHalt): Promise<void> {
    this.halted = end.state === 'blocked' ? { ...end, pluginVersion: this.version } : end
    this.show(end)
    this.log(`${end.state}, waiting for the owner`)
    await this.save({ halted: this.halted })
  }

  private async waitForRetry(halt: ChatAppHalt, plugin: RunningChatApp | null): Promise<void> {
    const { state, text, pluginVersion } = halt
    if (state !== 'blocked' || !plugin || plugin.version === pluginVersion) {
      await this.wait({ state, text })
      return
    }
    if (!pluginVersion) {
      // Older files have no fingerprint. The first running plugin establishes the baseline.
      this.halted = { ...halt, pluginVersion: plugin.version }
      await this.save({ halted: this.halted })
      return
    }
    this.halted = null
    this.hangs = 0
    this.failures = 0
    await this.save({ halted: undefined })
  }

  /** The login goes last: while it is there, the next start finishes this. */
  private async erase(record: ChatAppAccount): Promise<void> {
    const { account, botId } = record
    try {
      await this.deps.clearData(record)
      // An unproven one was never listed, and the list may still name an account whose login is lost.
      if (record.leaving === 'removed') {
        await this.deps.updateBot(botId)
      }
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
    // The update may have come while the last try was still ending.
    if (this.turn.signal.aborted || (state === 'waiting' && this.isRepaired())) {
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
