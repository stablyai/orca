import { randomUUID } from 'node:crypto'
import { botPluginAccounts, type Bot, type BotPluginAccount } from '#shared/bot-types'
import type {
  ConnectorPluginAccount,
  ConnectorPluginClaim,
  ConnectorPluginRefusal
} from '#shared/connector-bot-plugin-contract'
import { pluginAccountId, pluginAccountsOf } from '#shared/connectors/plugin-chat-accounts'
import { errorMessage } from '#shared/errors/error-message'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import type { ChatIncoming, ChatLogin } from '#shared/plugins/workers/plugin-chat-protocol'
import type { LocalConnectorHostService } from '../../connector-cloud/local-connector-host-lifecycle'
import { ClaimCodes } from '../../local-connectors/claim-codes'
import { onSystemResume } from '../../power/system-power-lifecycle'
import { outsideActiveRpcCall } from '../../runtime/rpc/callers/active-call'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppAccount } from './chat-app-account-store'
import type { ChatAppInbox, ChatAppInboxAccount } from './chat-app-inbox'
import type { ChatAppOutbox } from './chat-app-outbox'
import type { ChatAppPresses } from './chat-app-presses'
import {
  ChatAppLine,
  type ChatAppConnectResult,
  type ChatAppLineDeps,
  listedRefusal,
  type ChatAppLineStatus,
  type ChatAppRefusal
} from './chat-app-line'
import {
  chatAppStaysOn,
  logChatApp,
  onChatAppPluginsChanged,
  runningChatApp
} from './chat-app-plugin-slot'

/** Whoever types a name waits for it. */
const SEARCH_MS = 5_000

export type ChatAppConnectionKeeperDeps = Pick<ChatAppLineDeps, 'store' | 'botExists'> & {
  inbox: Pick<
    ChatAppInbox,
    'connected' | 'received' | 'moved' | 'grew' | 'seen' | 'people' | 'leave' | 'forget' | 'close'
  >
  outbox: Pick<ChatAppOutbox, 'connected' | 'disconnected' | 'repliesFilled'>
  presses: Pick<ChatAppPresses, 'pressed' | 'forget'>
  bot: (botId: string) => Bot | undefined
  clearPluginData: (pluginKey: string, account: string) => void | Promise<void>
  /** From before `forgetBot` until the bot is gone: no login may come after the mark. */
  botBeingDeleted: (botId: string) => boolean
  listAccounts: (botId: string, accounts: BotPluginAccount[]) => Promise<void>
  onStateChanged?: () => void
}

export type ChatAppAccountStatus = Omit<ChatAppAccount, 'login' | 'halted' | 'leaving'> &
  ChatAppLineStatus & { listedId: string }

/** Its id in the bot's record; null until it is known who it is. */
const listedId = ({ me, ...row }: ChatAppAccount): string | null =>
  me ? pluginAccountId({ ...row, me }) : null

const ownerOf = ({ id, name }: ChatIncoming['sender']): NonNullable<ChatAppAccount['owner']> => ({
  id,
  ...(name ? { name } : {})
})

function talker(record: ChatAppAccount): ChatAppInboxAccount | null {
  const { account: binding, botId, app, appName = app, me, owner } = record
  const id = listedId(record)
  return id && me ? { id, binding, botId, appName, me: me.id, owner: owner?.id ?? null } : null
}

/** Beside another one of the same name, also what the app itself tells them apart by. */
function listedName(row: ChatAppAccount, rows: readonly ChatAppAccount[]): string | undefined {
  const { app, appName = app, me, server } = row
  const twins = rows.filter(
    (other) => (other.appName ?? other.app) === appName && other.me?.name === me?.name
  )
  if (twins.length < 2 || !me) {
    return me?.name
  }
  const servers = new Set(twins.map((twin) => twin.server))
  const told = server && servers.size === twins.length ? server : [me.id, server].join(' ').trim()
  return me.name ? `${me.name} (${told})` : told
}

/**
 * Keeps every account of a chat app plugin connected, on this computer. The file says what is wanted,
 * and one loop for each account (`ChatAppLine`) makes it so; what happens here only writes and wakes.
 */
export class ChatAppConnectionKeeper implements LocalConnectorHostService {
  private readonly lines = new Map<string, ChatAppLine>()
  private stops: (() => void)[] = []
  private stopped = false
  private readonly claimCodes = new ClaimCodes()

  constructor(private readonly deps: ChatAppConnectionKeeperDeps) {}

  async start(): Promise<void> {
    const { store } = this.deps
    this.stops = [
      onChatAppPluginsChanged(() => this.lines.forEach((line) => line.pluginsChanged())),
      onSystemResume(() => this.lines.forEach((line) => line.computerWokeUp()))
    ]
    await store.change((rows) => rows)
    for (const row of Object.values(store.rows)) {
      // The file is shared by profiles: a bot unknown here may be another profile's.
      if (row.leaving || this.deps.botExists(row.botId)) {
        this.follow(row)
      }
    }
    for (const botId of new Set(Object.values(store.rows).map((row) => row.botId))) {
      // Not awaited: a deletion of the bot may be waiting for this start.
      // Nor as whoever's read started it.
      void outsideActiveRpcCall(() => this.updateBot(botId)).catch((error: unknown) =>
        console.warn('[chat-apps] could not list the accounts of a bot', error)
      )
    }
  }

  private async updateBot(botId: string): Promise<void> {
    if (this.deps.botExists(botId)) {
      const all = Object.values(this.deps.store.rows).filter((row) => row.botId === botId)
      const rows = all.filter((row) => !row.leaving)
      const bot = this.deps.bot(botId)
      // One whose login is lost stays with its owner until somebody removes it.
      const kept = new Set(all.map(listedId))
      const lost = (bot ? botPluginAccounts(bot) : []).filter(({ id }) => !kept.has(id))
      const listed = [
        ...rows.flatMap((row) => {
          const { pluginKey, app, appName = app, owner } = row
          const id = listedId(row)
          const name = listedName(row, rows)
          return id
            ? [{ id, pluginKey, appName, ...(name ? { name } : {}), ...(owner ? { owner } : {}) }]
            : []
        }),
        ...lost
      ]
      const ids = new Set(listed.map(({ id }) => id))
      const isLess = bot && botPluginAccounts(bot).some(({ id }) => !ids.has(id))
      const save = () => this.deps.listAccounts(botId, listed)
      // An account's loop still runs as whoever connected it, who need not be who removed one.
      await (isLess ? outsideActiveRpcCall(save) : save())
    }
  }

  stop(): void {
    this.stopped = true
    this.stops.splice(0).forEach((stop) => stop())
    this.lines.forEach((line) => line.stop())
    this.deps.inbox.close()
  }

  list(): ChatAppAccountStatus[] {
    return [...this.lines.values()].flatMap(({ record, status }) => {
      // Who it is, is written with a proven login.
      const id = record && listedId(record)
      if (!id) {
        return []
      }
      const { login: _login, halted: _halted, leaving: _leaving, ...shown } = record
      return { ...shown, ...status, listedId: id }
    })
  }

  /** Whether an account of a bot's record is connected or connects again without its owner. */
  staysOn(id: string): boolean {
    return this.list().some(
      ({ listedId: listed, state, pluginKey, app }) =>
        listed === id &&
        (state === 'connected' ||
          (['connecting', 'waiting', 'plugin-stopped'].includes(state) &&
            chatAppStaysOn(pluginKey, app)))
    )
  }

  accounts(): ConnectorPluginAccount[] {
    return this.list().map(({ listedId: id, pluginKey, app, botId, state, text, owner }) => {
      const login = Object.entries(this.loginOf(botId, id) ?? {})
      const secret = runningChatApp(pluginKey, app)?.secretKeys(login.map(([key]) => key))
      return {
        id,
        botId,
        state,
        ...(text ? { text } : {}),
        ...(owner ? { owner } : {}),
        ...(secret
          ? { typed: Object.fromEntries(login.filter(([key]) => !secret.includes(key))) }
          : {})
      }
    })
  }

  private listed(botId: string, id: string): ChatAppAccountStatus | undefined {
    return this.list().find((row) => row.botId === botId && row.listedId === id)
  }

  /** Whether an account has its owner yet, with the code to send while it does not. */
  claimState(botId: string, id: string): ConnectorPluginClaim | null {
    const row = this.listed(botId, id)
    return !row
      ? null
      : row.owner
        ? { status: 'claimed', accountId: id, owner: row.owner }
        : {
            status: 'pending',
            accountId: id,
            code: this.claimCodes.current(row.account),
            ...(row.me?.name ? { name: row.me.name } : {})
          }
  }

  /** Whether the bot has this account, of this chat app: a page left open must not bring back what was
   *  removed, and no plugin gets the login of another one. */
  isListed(input: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'botId'>, id: string): boolean {
    return (
      id.startsWith(pluginAccountsOf(input)) &&
      (this.listed(input.botId, id) !== undefined || this.inRecord(input.botId, id) !== undefined)
    )
  }

  private inRecord(botId: string, id: string): BotPluginAccount | undefined {
    const bot = this.deps.bot(botId)
    return bot && botPluginAccounts(bot).find((account) => account.id === id)
  }

  /** `id`: a new login for that account. When its login is lost the same account connects anew.
   *  `by`: who signed in, for an account that has no owner, also not in the bot's record.
   *  Nothing is saved once `signal` fired. */
  async connectListed(
    input: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'botId' | 'login'>,
    id?: string,
    { by, signal }: { by?: ChatIncoming['sender']; signal?: AbortSignal } = {}
  ): Promise<ConnectorPluginClaim | ConnectorPluginRefusal> {
    if (id !== undefined && !this.isListed(input, id)) {
      return { status: 'refused', reason: 'gone' }
    }
    const known = id === undefined ? undefined : this.listed(input.botId, id)
    const owner = by && !by.bot ? ownerOf(by) : undefined
    const result = known
      ? await this.signInAgain(known.account, input.login, { owner, signal })
      : await this.connect(input, { listedAs: id, owner, signal })
    if (!result.ok) {
      return listedRefusal(result)
    }
    this.claimCodes.expire(result.account)
    const row = this.list().find(({ account }) => account === result.account)
    const claim = row && this.claimState(input.botId, row.listedId)
    return claim ?? { status: 'refused', reason: 'gone' }
  }

  async retryListed(botId: string, id: string): Promise<void> {
    const row = this.listed(botId, id)
    if (row) {
      await this.retry(row.account)
    }
  }

  private async claim(record: ChatAppAccount, { sender, text }: ChatIncoming): Promise<boolean> {
    if (this.claimCodes.check(record.account, text) !== 'match') {
      return false
    }
    await this.deps.store.update(record.account, { owner: ownerOf(sender) })
    await this.updateBot(record.botId)
    this.deps.onStateChanged?.()
    return true
  }

  /** What an account signs in with today; its plugin may need it to sign in again. */
  loginOf(botId: string, id: string): ChatLogin | undefined {
    const row = this.listed(botId, id)
    return row && this.deps.store.rows[row.account]?.login
  }

  repliesFilled(): void {
    this.deps.outbox.repliesFilled()
  }

  /** Who wrote to the bot in an account of its record, and whom its app knows by that text. */
  async people(botId: string, id: string, text: string): Promise<ChatIncoming['sender'][]> {
    const row = this.listed(botId, id)
    if (!row) {
      return []
    }
    const searchWords = toSearchWords(text)
    const met = (await this.deps.inbox.people(id)).filter((person) => {
      if (searchWords.length === 0) {
        return true
      }
      const folded = foldSearchText(
        [person.name, person.handle, person.id].filter(Boolean).join('\n')
      )
      return searchWords.every((word) => includesComposedSearchText(folded, word))
    })
    const app = this.connection(row.account)
    const said =
      searchWords.length > 0 && app?.can.includes('find')
        ? await app.find({ text: text.trim(), want: 'people' }, AbortSignal.timeout(SEARCH_MS))
        : null
    const found = said?.kind === 'done' ? (said.people ?? []) : []
    const known = new Set([row.me?.id, ...met.map((person) => person.id)])
    return [...met, ...found.filter((person) => !known.has(person.id))]
  }

  /** The account's open connection, or null while there is none. */
  connection(account: string): PluginChatConnection | null {
    return this.lines.get(account)?.live ?? null
  }

  /** The login is saved only once it has connected; until then there is a row without it. */
  async connect(
    input: Pick<ChatAppAccount, 'pluginKey' | 'app' | 'botId' | 'login'>,
    more: Pick<Parameters<ChatAppLine['try']>[0], 'listedAs' | 'owner' | 'signal'> = {}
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
    const result = line.try({ login, ...more })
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
  async signInAgain(
    account: string,
    login: ChatLogin,
    more: Pick<Parameters<ChatAppLine['try']>[0], 'owner' | 'signal'> = {}
  ): Promise<ChatAppConnectResult> {
    const line = this.lines.get(account)
    if (!line?.record || line.record.leaving) {
      return { ok: false, reason: 'gone' }
    }
    if (line.attempt) {
      return { ok: false, reason: 'busy' }
    }
    return this.refusal({ ...line.record, login }) ?? line.try({ login, ...more })
  }

  /** The owner wants Orca to come back in, or not to wait for the next try. */
  async retry(account: string): Promise<void> {
    await this.lines.get(account)?.retry()
  }

  /** Done once it is written; the account then stays as `removing` until everything is deleted. */
  disconnect(account: string): Promise<void> {
    return this.remove((row) => row.account === account)
  }

  /** By the id that the bot's record has for it. */
  async disconnectListed(botId: string, id: string): Promise<void> {
    // Also a try with a new login for an account whose old one is lost.
    const isIt = (row: ChatAppAccount): boolean =>
      listedId(row) === id || this.lines.get(row.account)?.attempt?.listedAs === id
    await this.remove((row) => row.botId === botId && isIt(row))
    await this.forgetLost(id)
  }

  /** The account whose login of now was saved with this signal; one with a newer login stays. */
  takeBack(signal: AbortSignal): Promise<void> {
    return this.remove((row) => this.lines.get(row.account)?.provenBy === signal)
  }

  /** The bot went to another computer: its accounts connect here no more. */
  leaveBot(botId: string): void {
    this.lines.forEach((line) => line.record?.botId === botId && line.stop())
  }

  async forgetBot(botId: string): Promise<void> {
    const bot = this.deps.bot(botId)
    await this.remove((row) => row.botId === botId)
    for (const { id } of bot ? botPluginAccounts(bot) : []) {
      await this.forgetLost(id)
    }
  }

  /** What is kept of an account goes with its login; without one nothing else would delete it. */
  private async forgetLost(id: string): Promise<void> {
    if (!Object.values(this.deps.store.rows).some((row) => listedId(row) === id)) {
      await this.deps.inbox.forget(id)
    }
  }

  forgetPlugin(pluginKey: string): Promise<void> {
    return this.remove((row) => row.pluginKey === pluginKey && this.deps.botExists(row.botId))
  }

  private async remove(matches: (row: ChatAppAccount) => boolean): Promise<void> {
    const { store } = this.deps
    await store.change((rows) => {
      const left = Object.values(rows).filter(matches)
      const next = { ...rows }
      for (const row of left) {
        this.claimCodes.clear(row.account)
        next[row.account] = {
          halted: { state: 'signed-out' },
          ...row,
          leaving: 'removed',
          // At once: an older Orca may drop `leaving` when it writes the file.
          login: {}
        }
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
    const { botExists, botBeingDeleted } = this.deps
    if (this.stopped || !botExists(botId) || botBeingDeleted(botId)) {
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
      log: logChatApp,
      ownerOf: (botId, id) => this.inRecord(botId, id)?.owner,
      updateBot: (botId) => this.updateBot(botId),
      received: async (record, message) => {
        const account = talker(record)
        if (!account) {
          throw new Error('it is not known yet whose message this is')
        }
        const isHere = () => {
          const row = this.deps.store.rows[record.account]
          return row !== undefined && !row.leaving
        }
        await this.deps.inbox.received(account, message, () => this.claim(record, message), isHere)
      },
      moved: async (record, from, to) => {
        const id = listedId(record)
        if (id && !(await this.deps.inbox.moved(id, from, to))) {
          const why = 'Orca never took a message from the old id, or it knows the new one already'
          logChatApp(record.pluginKey, `the new id of a chat was not taken: ${why}`)
        }
      },
      grew: async (record, chat, hasGrown) => {
        const id = listedId(record)
        await (id && this.deps.inbox.grew(id, chat, hasGrown))
      },
      pressed: async (record, press) => {
        const account = talker(record)
        return account ? this.deps.presses.pressed(account, press) : {}
      },
      seen: async (record) => {
        const id = listedId(record)
        return id ? this.deps.inbox.seen(id) : undefined
      },
      onLive: async (record, connection) => {
        const account = talker(record)
        if (account && connection) {
          this.deps.outbox.connected(account, connection)
          this.deps.inbox.connected()
        } else if (account) {
          const isLeaving = this.deps.store.rows[record.account]?.leaving === 'removed'
          const left = isLeaving && this.deps.inbox.leave(account.id)
          this.deps.outbox.disconnected(account.id)
          await left
        }
      },
      clearData: async (record) => {
        await this.deps.clearPluginData(record.pluginKey, record.account)
        const id = listedId(record)
        // Connected anew meanwhile: what is kept is the new one's.
        const again = Object.values(this.deps.store.rows).some(
          (other) => !other.leaving && listedId(other) === id
        )
        if (id && !again) {
          this.deps.presses.forget(id)
          await this.deps.inbox.forget(id)
        }
      },
      onStatus: () => this.deps.onStateChanged?.()
    })
    this.lines.set(row.account, line)
    return line
  }
}
