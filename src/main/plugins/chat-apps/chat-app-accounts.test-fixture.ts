import { cpSync, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import type {
  ChatOptionalCall,
  ChatOutgoing,
  ChatDone,
  ChatSendResult
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { Bot } from '#shared/bot-types'
import type { PluginService } from '../plugin-service'
import type { PluginWorkerChatHandle } from '../workers/parent-process/plugin-host-process-types'
import type {
  PluginChatConnectInput,
  PluginChatConnection
} from '../workers/parent-process/plugin-worker-chat-connections'

export const emptyInbox = {
  connected: () => undefined,
  seen: async () => undefined,
  received: async () => undefined,
  moved: async () => true,
  grew: async () => undefined,
  people: async () => [],
  forget: async () => undefined,
  leave: async () => undefined,
  close: () => undefined
}
export const emptyOutbox = {
  connected: () => undefined,
  disconnected: () => undefined,
  repliesFilled: () => undefined
}
export const noPresses = { pressed: async () => ({}), forget: () => undefined }
/** For an Orca in which nobody writes. */
export const noConversations = {
  bot: () => undefined,
  seam: () => null,
  host: () => ({}),
  journal: async () => null,
  tellOwner: () => undefined
}

type FakeConnection = { input: PluginChatConnectInput; closed: boolean; started?: string }

export const SCOUT = { id: 'scout', name: 'Scout' }
export const APP = { pluginKey: 'acme.my-app', app: 'my-app' }
const INSTALLED = {
  pluginKey: APP.pluginKey,
  manifest: {
    contributes: { chatApps: [{ id: 'my-app', name: 'My App', chatApi: 'trial-2', fields: [] }] }
  }
}

/** The chat app and its plugin; it knows how many connections of a login are open at a time. */
export class FakePlugin {
  tries: FakeConnection[] = []
  mostOpen = 0
  started = 0
  me = SCOUT
  /** Runs inside `connect`; throws to fail it. */
  onConnect: (input: PluginChatConnectInput) => void | Promise<void> = () => undefined
  onClose: () => void | Promise<void> = () => undefined
  posts: ChatOutgoing[] = []
  onPost: (message: ChatOutgoing) => ChatSendResult | Promise<ChatSendResult> = () => ({
    kind: 'done'
  })
  /** The functions a plugin may leave out, and what was asked of them. */
  can: ChatOptionalCall[] = []
  changes: [ChatOptionalCall, string, string?][] = []
  onChange: () => ChatDone = () => ({ kind: 'done' })
  /** Turned off by the owner. */
  isOff = false
  /** Its version of now still brings the app. */
  hasApp = true
  /** Given up, or refused by Orca. */
  isErrored = false
  private version = 'version 1'
  private listeners = new Set<(event: { contentPacksChanged: boolean }) => void>()
  private chat: PluginWorkerChatHandle | null = this.newProcess()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slot calls only these members.
  service = {
    onChanged: (listener: (event: { contentPacksChanged: boolean }) => void) => {
      this.listeners.add(listener)
      return () => this.listeners.delete(listener)
    },
    runningWorker: () => (this.chat ? { chat: this.chat } : null),
    getDiscovered: () => [INSTALLED],
    findApprovedPlugin: () =>
      this.isOff
        ? null
        : {
            ...INSTALLED,
            manifest: this.hasApp ? INSTALLED.manifest : { contributes: {} },
            consentFingerprint: this.version
          },
    workerState: () => ({ state: this.isErrored ? 'errored' : 'restarting', restarts: 0 }),
    activationError: () => null,
    captureLog: () => () => undefined
  } as unknown as PluginService

  get last(): FakeConnection {
    return this.tries.at(-1)!
  }

  crash(): void {
    this.chat = null
    const open = this.tries.filter(({ closed }) => !closed)
    open.forEach((entry) => (entry.closed = true))
    open.forEach((entry) => entry.input.listener.ended('the plugin stopped'))
    this.listeners.forEach((listener) => listener({ contentPacksChanged: false }))
  }

  stop(): void {
    this.chat = null
    this.listeners.forEach((listener) => listener({ contentPacksChanged: false }))
  }

  announceUpdate(): void {
    this.version = 'version 2'
    this.listeners.forEach((listener) => listener({ contentPacksChanged: true }))
  }

  update(): void {
    this.announceUpdate()
    this.startAgain()
  }

  startAgain(): void {
    this.chat = this.newProcess()
    this.listeners.forEach((listener) => listener({ contentPacksChanged: false }))
  }

  mentions = false
  /** Set before the plugin starts again; it then has a `signIn`. */
  onSignIn: PluginWorkerChatHandle['signIn'] | null = null
  onHistory: PluginChatConnection['history'] = async () => ({ kind: 'unknown' })

  private newProcess(): PluginWorkerChatHandle {
    return {
      apps: ['my-app'],
      signIns: this.onSignIn ? ['my-app'] : [],
      signIn: (input) => this.onSignIn!(input),
      connect: (input) => this.connect(input),
      holdPosts: async () => () => undefined
    }
  }

  private async connect(input: PluginChatConnectInput): Promise<PluginChatConnection> {
    const entry: FakeConnection = { input, closed: false }
    this.tries.push(entry)
    this.mostOpen = Math.max(this.mostOpen, this.tries.filter(({ closed }) => !closed).length)
    try {
      await this.onConnect(input)
    } catch (error) {
      entry.closed = true
      throw error
    }
    const { me, can } = this
    return {
      me,
      server: 'chat.example.com',
      can,
      limits: { text: { max: 4000, countIn: 'characters', mentions: this.mentions } },
      start: () => {
        this.started += 1
        entry.started = me.id
      },
      send: async (message) => {
        this.posts.push(message)
        return this.onPost(message)
      },
      edit: async ({ message }, { text }) => {
        this.changes.push(['edit', message, text])
        return this.onChange()
      },
      remove: async ({ message }) => {
        this.changes.push(['remove', message])
        return this.onChange()
      },
      download: async () => ({ kind: 'unknown' }),
      history: async (...asked) => this.onHistory(...asked),
      openDirect: async () => ({ kind: 'unknown' }),
      find: async () => ({ kind: 'unknown' }),
      isMember: async () => ({ kind: 'unknown' }),
      busy: async ({ message }, on) => {
        this.changes.push(['busy', message, String(on)])
        return this.onChange()
      },
      gone: new AbortController().signal,
      close: async () => {
        await this.onClose()
        entry.closed = true
      }
    }
  }
}

/** When each test begins. */
export const NOW = 1_800_000_000_000

/** Orca and one chat app plugin on a folder of their own. */
class ChatAppTestWorld {
  folder = ''
  plugin = new FakePlugin()
  readonly cleared: string[] = []
  clearFails = false
  /** What the bot's record says. */
  bot: Bot | undefined
  /** Runs before the bot's record is written. */
  onListed: () => void = () => undefined
  /** What that write waits for. */
  listing: () => Promise<void> | undefined = () => undefined
  quitOrca: () => Promise<unknown> = async () => undefined
  readonly killed: string[] = []

  begin(): void {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'], now: NOW })
    vi.resetModules()
    vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'main')
    this.folder = mkdtempSync(join(tmpdir(), 'orca-chat-apps-'))
    this.plugin = new FakePlugin()
    this.cleared.length = 0
    this.clearFails = false
    this.bot = undefined
    this.onListed = () => undefined
    this.listing = () => undefined
  }

  async end(): Promise<void> {
    await this.quitOrca()
    this.quitOrca = async () => undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
    for (const folder of [this.folder, ...this.killed.splice(0)]) {
      await rm(folder, { recursive: true, force: true, maxRetries: 5 })
    }
  }

  /** Nothing that Orca has not written by now is ever written. */
  async killOrca(): Promise<void> {
    this.killed.push(this.folder)
    this.folder = mkdtempSync(join(tmpdir(), 'orca-chat-apps-'))
    cpSync(this.killed.at(-1)!, this.folder, { recursive: true })
    await this.quitOrca()
    this.quitOrca = async () => undefined
  }

  async setTestSecrets() {
    const { setSecretStore } = await import('#shared/secure-storage/secret-store')
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(`sealed:${Buffer.from(text).toString('hex')}`),
      decryptString: (sealed) => Buffer.from(sealed.toString().slice(7), 'hex').toString()
    })
  }

  /** Orca starting on this folder; the saved accounts are the ones of the last run. */
  async startOrca(bots = ['bot-1']) {
    await this.quitOrca()
    vi.resetModules()
    await this.setTestSecrets()
    const { ChatAppConnectionKeeper } = await import('./chat-app-connection-keeper')
    const { ChatAppAccountStore } = await import('./chat-app-account-store')
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    const { publishSystemResume } = await import('../../power/system-power-lifecycle')
    bindChatAppPlugins(this.plugin.service)
    const store = new ChatAppAccountStore(join(this.folder, 'accounts.enc'))
    const keeper = new ChatAppConnectionKeeper({
      store,
      botExists: (botId) => bots.includes(botId),
      botBeingDeleted: () => false,
      bot: () => this.bot,
      listAccounts: async (_botId, pluginAccounts) => {
        this.onListed()
        await this.listing()
        this.bot &&= { ...this.bot, pluginAccounts }
      },
      inbox: emptyInbox,
      outbox: emptyOutbox,
      presses: noPresses,
      clearPluginData: (pluginKey, account) => {
        if (this.clearFails) {
          throw new Error('disk is full')
        }
        this.cleared.push(`${pluginKey} ${account}`)
      }
    })
    await keeper.start()
    this.quitOrca = () => {
      keeper.stop()
      // Reads after every write that is still under way.
      return store.change((rows) => rows).catch(() => undefined)
    }
    return { keeper, store, wakeUp: publishSystemResume }
  }

  /** A connect that ignores its signal: Orca ends the plugin, also for its other accounts. */
  readonly hang = (): never => {
    this.plugin.crash()
    setTimeout(() => this.plugin.startAgain(), 1_000)
    throw Object.assign(new Error('connect timed out'), { code: 'timeout' })
  }

  async connected(login: Record<string, string> = { token: 'first' }) {
    const orca = await this.startOrca()
    const result = await orca.keeper.connect({ ...APP, botId: 'bot-1', login })
    if (!result.ok) {
      throw new Error(result.reason)
    }
    return { ...orca, account: result.account }
  }

  readonly passed = (ms: number) => vi.advanceTimersByTimeAsync(ms)
}

/** A new world for each test of the file. */
export function chatAppTestWorld(): ChatAppTestWorld {
  const world = new ChatAppTestWorld()
  beforeEach(() => world.begin())
  afterEach(() => world.end())
  return world
}
