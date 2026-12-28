import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { BotMessagingHosts } from '../../runtime/agent-session/bots/bot-removal'
import type { PluginService } from '../plugin-service'
import { installTestPlugin } from '../plugin-service.test-fixture'
import type { PluginWorkerChatHandle } from '../workers/parent-process/plugin-host-process-types'
import type {
  PluginChatConnectInput,
  PluginChatConnection
} from '../workers/parent-process/plugin-worker-chat-connections'

type FakeConnection = { input: PluginChatConnectInput; closed: boolean; started?: string }

const SCOUT = { id: 'scout', name: 'Scout' }
const APP = { pluginKey: 'acme.my-app', app: 'my-app' }

/** The chat app and its plugin; it knows how many connections of a login are open at a time. */
class FakePlugin {
  tries: FakeConnection[] = []
  mostOpen = 0
  started = 0
  me = SCOUT
  /** Runs inside `connect`; throws to fail it. */
  onConnect: (input: PluginChatConnectInput) => void | Promise<void> = () => undefined
  onClose: () => void | Promise<void> = () => undefined
  private listeners = new Set<(event: { contentPacksChanged: boolean }) => void>()
  private chat: PluginWorkerChatHandle | null = this.newProcess()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slot calls only these four members.
  service = {
    onChanged: (listener: (event: { contentPacksChanged: boolean }) => void) => {
      this.listeners.add(listener)
      return () => this.listeners.delete(listener)
    },
    runningWorker: () => (this.chat ? { chat: this.chat } : null),
    findApprovedPlugin: () => ({
      manifest: {
        contributes: { chatApps: [{ id: 'my-app', name: 'My App', chatApi: 1, fields: [] }] }
      }
    }),
    captureLog: () => () => undefined
  } as unknown as PluginService

  get last(): FakeConnection {
    return this.tries.at(-1)!
  }

  crash(): void {
    this.chat = null
    this.tries.forEach((entry) => (entry.closed = true))
    this.last.input.listener.ended('the plugin stopped')
    this.listeners.forEach((listener) => listener({ contentPacksChanged: false }))
  }

  stop(): void {
    this.chat = null
    this.listeners.forEach((listener) => listener({ contentPacksChanged: false }))
  }

  startAgain(): void {
    this.chat = this.newProcess()
    this.listeners.forEach((listener) => listener({ contentPacksChanged: false }))
  }

  private newProcess(): PluginWorkerChatHandle {
    return { apps: ['my-app'], connect: (input) => this.connect(input) }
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
    const { me } = this
    return {
      me,
      server: 'chat.example.com',
      limits: { text: { max: 4000, countIn: 'characters' } },
      start: () => {
        this.started += 1
        entry.started = me.id
      },
      send: async () => ({ kind: 'done' }),
      close: async () => {
        await this.onClose()
        entry.closed = true
      }
    }
  }
}

describe('ChatAppConnectionKeeper', () => {
  let folder: string
  let plugin: FakePlugin
  const cleared: string[] = []
  let clearFails = false
  let quitOrca: () => Promise<unknown> = async () => undefined

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    vi.resetModules()
    vi.stubEnv('ORCA_CHAT_APP_PLUGINS', '1')
    folder = mkdtempSync(join(tmpdir(), 'orca-chat-apps-'))
    plugin = new FakePlugin()
    cleared.length = 0
    clearFails = false
  })
  afterEach(async () => {
    await quitOrca()
    quitOrca = async () => undefined
    vi.useRealTimers()
    vi.unstubAllEnvs()
    rmSync(folder, { recursive: true, force: true })
  })

  async function setTestSecrets() {
    const { setSecretStore } = await import('#shared/secure-storage/secret-store')
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(`sealed:${Buffer.from(text).toString('hex')}`),
      decryptString: (sealed) => Buffer.from(sealed.toString().slice(7), 'hex').toString()
    })
  }

  /** Orca starting on this folder; the saved accounts are the ones of the last run. */
  async function startOrca(bots = ['bot-1']) {
    await quitOrca()
    vi.resetModules()
    await setTestSecrets()
    const { ChatAppConnectionKeeper } = await import('./chat-app-connection-keeper')
    const { ChatAppAccountStore } = await import('./chat-app-account-store')
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    const { publishSystemResume } = await import('../../power/system-power-lifecycle')
    bindChatAppPlugins(plugin.service)
    const store = new ChatAppAccountStore(join(folder, 'accounts.enc'))
    const keeper = new ChatAppConnectionKeeper({
      store,
      botExists: (botId) => bots.includes(botId),
      botBeingDeleted: () => false,
      received: async () => undefined,
      clearPluginData: (pluginKey, account) => {
        if (clearFails) {
          throw new Error('disk is full')
        }
        cleared.push(`${pluginKey} ${account}`)
      }
    })
    await keeper.start()
    quitOrca = () => {
      keeper.stop()
      // Reads after every write that is still under way.
      return store.change((rows) => rows).catch(() => undefined)
    }
    return { keeper, store, wakeUp: publishSystemResume }
  }

  /** A connect that ignores its signal: Orca ends the plugin, also for its other accounts. */
  const hang = (): never => {
    plugin.crash()
    setTimeout(() => plugin.startAgain(), 1_000)
    throw Object.assign(new Error('connect timed out'), { code: 'timeout' })
  }

  async function connected(login: Record<string, string> = { token: 'first' }) {
    const orca = await startOrca()
    const result = await orca.keeper.connect({ ...APP, botId: 'bot-1', login })
    if (!result.ok) {
      throw new Error(result.reason)
    }
    return { ...orca, account: result.account }
  }

  const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  // Trying a wrong login again and again gets an account locked, and the crash loop hides the reason.
  it('waits for the owner after a wrong login, also after a wake-up and a restart', async () => {
    const { wakeUp } = await connected()
    plugin.onConnect = ({ listener }) => {
      listener.status({ state: 'signed-out', text: 'Token was revoked' })
      throw new Error('wrong login')
    }
    plugin.last.input.listener.status({ state: 'disconnected' })
    await passed(60 * 60_000)
    wakeUp()
    await passed(60 * 60_000)
    expect(plugin.tries).toHaveLength(2)

    const { keeper } = await startOrca()
    await passed(60 * 60_000)
    expect(plugin.tries).toHaveLength(2)
    const [saved] = keeper.list()
    expect(saved).toMatchObject({ state: 'signed-out', text: 'Token was revoked' })

    plugin.onConnect = () => undefined
    expect(await keeper.signInAgain(saved!.account, { token: 'second' })).toMatchObject({
      ok: true
    })
    expect(plugin.last.input).toMatchObject({
      account: saved!.account,
      login: { token: 'second' }
    })
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
    plugin.last.input.listener.status({ state: 'disconnected' })
    await passed(0)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
  })

  // Two connections of one login answer twice, or the app throws one of them out for good.
  it('comes back without end, with longer pauses and never two connections', async () => {
    await connected()
    const startedAt = performance.now()
    const at: number[] = []
    plugin.onConnect = () => {
      at.push(Math.round((performance.now() - startedAt) / 1000))
      throw new Error('no network')
    }
    plugin.last.input.listener.status({ state: 'disconnected' })
    await passed(12 * 60_000)
    expect(at).toEqual([0, 1, 6, 21, 81, 381, 681])
    expect(plugin.mostOpen).toBe(1)
  })

  it('replaces the connection when the computer wakes up, and does not sit out a pause', async () => {
    const { wakeUp, keeper } = await connected()
    wakeUp()
    await passed(0)
    expect(plugin.tries.map(({ closed }) => closed)).toEqual([true, false])
    plugin.onConnect = () => {
      throw new Error('no network')
    }
    plugin.last.input.listener.status({ state: 'disconnected' })
    await passed(100_000)
    const before = plugin.tries.length
    plugin.onConnect = () => undefined
    wakeUp()
    await passed(0)
    expect(plugin.tries).toHaveLength(before + 1)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
    expect(plugin.mostOpen).toBe(1)
  })

  it('connects again when the plugin has a new process, and not before', async () => {
    const { keeper } = await connected()
    plugin.crash()
    await passed(10 * 60_000)
    expect(plugin.tries).toHaveLength(1)
    expect(keeper.list()[0]).toMatchObject({ state: 'plugin-stopped' })
    plugin.startAgain()
    await passed(0)
    expect(plugin.tries).toHaveLength(2)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
  })

  // Each time such a login is tried, the plugin's other accounts lose their connection too.
  it('waits longer and longer with a login that hangs, also after a wake-up', async () => {
    const { wakeUp, keeper, account } = await connected()
    const startedAt = performance.now()
    const minutes: number[] = []
    plugin.onConnect = () => {
      minutes.push(Math.round((performance.now() - startedAt) / 60_000))
      hang()
    }
    plugin.last.input.listener.status({ state: 'disconnected' })
    await passed(15_000)
    wakeUp()
    await passed(3 * 60 * 60_000)
    expect(minutes).toEqual([0, 1, 6, 21, 81, 141])
    plugin.onConnect = () => undefined
    await keeper.retry(account)
    await passed(0)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
  })

  it('goes back to ordinary pauses once a login fails without hanging', async () => {
    const { wakeUp } = await connected()
    plugin.onConnect = hang
    plugin.last.input.listener.status({ state: 'disconnected' })
    await passed(30_000)
    const startedAt = performance.now()
    const at: number[] = []
    plugin.onConnect = () => {
      at.push(Math.round((performance.now() - startedAt) / 1000))
      throw new Error('no network')
    }
    await passed(10 * 60_000)
    expect(at).toEqual([30, 35, 50, 110, 410])
    wakeUp()
    await passed(0)
    expect(at.slice(5)).toEqual([600, 600])
  })

  it('shows a message that Orca could not read until it is started again', async () => {
    const { keeper } = await connected()
    const { listener } = plugin.last.input
    listener.refused({ chat: 'ops', why: 'too-long', detail: 'text: too big' })
    listener.status({ state: 'disconnected' })
    await passed(0)
    expect(keeper.list()[0]).toMatchObject({
      state: 'connected',
      refused: { chat: 'ops', why: 'too-long', count: 1 }
    })
  })

  // Who can ask and the running chats hang on the account; another bot must not inherit them.
  it('refuses a login of another bot and keeps the old one', async () => {
    const { keeper, store, account } = await connected()
    plugin.onConnect = ({ login }) => {
      plugin.me = login.token === 'other' ? { id: 'pip', name: 'Pip' } : SCOUT
    }
    expect(await keeper.signInAgain(account, { token: 'other' })).toEqual({
      ok: false,
      reason: 'other-bot',
      text: 'Pip'
    })
    await passed(0)
    expect(keeper.list()[0]).toMatchObject({ account, state: 'connected', me: SCOUT })
    expect(plugin.last).toMatchObject({ closed: false, input: { login: { token: 'first' } } })
    const [saved] = Object.values(store.rows)
    expect(saved).toMatchObject({ login: { token: 'first' } })
    expect(saved).not.toHaveProperty('halted')
    expect(plugin.mostOpen).toBe(1)
  })

  it('does not connect a login that another account already uses', async () => {
    const { keeper } = await connected()
    const same = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    expect(await keeper.connect(same)).toEqual({ ok: false, reason: 'in-use' })
    expect(plugin.tries).toHaveLength(1)
    const sameBot = { ...same, login: { token: 'second' } }
    expect(await keeper.connect(sameBot)).toEqual({ ok: false, reason: 'in-use' })
    expect(plugin.last.closed).toBe(true)
    expect(keeper.list()).toHaveLength(1)
  })

  it.each(['disconnect', 'delete the bot', 'uninstall'])(
    'leaves no login behind: %s',
    async (way) => {
      const { keeper, account } = await connected({ token: 'xoxo-secret' })
      const file = join(folder, 'accounts.enc')
      expect(readFileSync(file, 'utf8')).not.toContain('xoxo-secret')
      if (way === 'disconnect') {
        await keeper.disconnect(account)
      } else if (way === 'delete the bot') {
        await keeper.forgetBot('bot-1')
      } else {
        await keeper.forgetPlugin('acme.my-app')
        await vi.waitFor(() => expect(keeper.list()).toEqual([]))
      }
      await vi.waitFor(() => expect(keeper.list()).toEqual([]))
      expect(plugin.last.closed).toBe(true)
      expect(existsSync(file)).toBe(false)
      expect(cleared).toEqual([`acme.my-app ${account}`])
    }
  )

  // Either way the app may throw out the connection that worked.
  it('tries a login once at a time, also from two windows', async () => {
    const { keeper, account, wakeUp } = await connected()
    plugin.onConnect = () => {
      wakeUp()
      return passed(0).then(() => undefined)
    }
    const login = { token: 'second' }
    const results = await Promise.all([
      keeper.signInAgain(account, login),
      keeper.connect({ ...APP, botId: 'bot-1', login }),
      keeper.signInAgain(account, { token: 'third' })
    ])
    expect(results).toEqual([
      { ok: true, account },
      { ok: false, reason: 'in-use' },
      { ok: false, reason: 'busy' }
    ])
    expect(plugin.mostOpen).toBe(1)
    expect(plugin.tries).toHaveLength(2)
  })

  // Its text differs, so only the account it connects as tells. Two would answer everything twice.
  // `blocked` is the app's word that Orca must stay out, whatever the reason.
  it.each([
    ['disconnected', 'connected'],
    ['blocked', 'blocked']
  ] as const)(
    'refuses a second login of an account; the first is %s by it and then %s',
    async (thrownOut, then) => {
      const { keeper, account } = await connected()
      const running = plugin.last
      const { started } = plugin
      plugin.onConnect = ({ login }) => {
        if (login.token === 'second') {
          running.input.listener.status({ state: thrownOut })
          running.closed = true
        }
      }
      const second = { ...APP, botId: 'bot-1', login: { token: 'second' } }
      expect(await keeper.connect(second)).toEqual({ ok: false, reason: 'in-use' })
      expect(plugin.tries[1]).toMatchObject({ input: { login: second.login }, closed: true })
      await passed(60_000)
      expect(keeper.list()).toMatchObject([{ account, state: then }])
      expect(plugin.started).toBe(then === 'connected' ? started + 1 : started)
    }
  )

  it('takes one of two logins of the same account that are tried together', async () => {
    const { keeper, store } = await startOrca()
    const tries = ['first', 'second'].map((token) =>
      keeper.connect({ ...APP, botId: 'bot-1', login: { token } })
    )
    const results = await Promise.all(tries)
    expect(results.map((result) => result.ok || result.reason).sort()).toEqual(['in-use', true])
    expect(plugin.started).toBe(1)
    await vi.waitFor(() => expect(Object.keys(store.rows)).toHaveLength(1))
    expect(plugin.tries.filter(({ closed }) => !closed)).toHaveLength(1)
  })

  it('goes on with the old login when the new one cannot be saved', async () => {
    const { keeper, store, account } = await connected()
    plugin.me = { id: 'scout', name: 'New name' }
    vi.spyOn(store, 'change').mockRejectedValueOnce(new Error('disk is full'))
    expect(await keeper.signInAgain(account, { token: 'second' })).toEqual({
      ok: false,
      reason: 'not-saved',
      text: 'disk is full'
    })
    await passed(0)
    expect(plugin.last).toMatchObject({ closed: false, input: { login: { token: 'first' } } })
    expect(plugin.mostOpen).toBe(1)
    await startOrca()
    await passed(0)
    expect(plugin.last.input.login).toEqual({ token: 'first' })
  })

  it('leaves nothing of a first login that cannot be saved', async () => {
    const { keeper, store } = await startOrca()
    const input = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    const change = vi.spyOn(store, 'change').mockRejectedValueOnce(new Error('disk is full'))
    expect(await keeper.connect(input)).toMatchObject({ ok: false, reason: 'not-saved' })
    expect(plugin.tries).toHaveLength(0)
    plugin.onConnect = () => void change.mockRejectedValueOnce(new Error('disk is full'))
    expect(await keeper.connect(input)).toMatchObject({ ok: false, reason: 'not-saved' })
    expect(plugin.last.closed).toBe(true)
    await vi.waitFor(() => expect(store.rows).toEqual({}))
    expect(cleared).toEqual([`acme.my-app ${plugin.last.input.account}`])
    plugin.onConnect = () => undefined
    expect(await keeper.connect(input)).toMatchObject({ ok: true })
  })

  // A plugin installed again would find the login and connect with it.
  it.each(['uninstalled while connecting', 'uninstalled while saving', 'quit while connecting'])(
    'keeps no login when %s',
    async (what) => {
      const { keeper, store } = await startOrca()
      const held = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      const hold = () => {
        reached.resolve()
        return held.promise
      }
      plugin.onConnect = hold
      const result = keeper.connect({ ...APP, botId: 'bot-1', login: { token: 'first' } })
      await reached.promise
      // An older Orca knows no `leaving`, but it does not connect what is halted.
      expect(Object.values(store.rows)).toMatchObject([
        { login: {}, halted: { state: 'signed-out' } }
      ])
      if (what.startsWith('quit')) {
        keeper.stop()
        held.resolve()
      } else {
        const uninstalled = keeper.forgetPlugin('acme.my-app')
        if (what.endsWith('saving')) {
          held.resolve()
        }
        await uninstalled
        held.resolve()
      }
      expect(keeper.list()).toEqual([])
      expect(await result).toEqual({ ok: false, reason: 'gone' })
      await store.change((rows) => rows)
      expect(Object.values(store.rows).filter(({ leaving }) => !leaving)).toEqual([])
      expect(JSON.stringify(store.rows)).not.toContain('first')
      expect(plugin.tries.map(({ closed }) => closed)).toEqual([true])
    }
  )

  it('does not connect after Orca quit, also when a retry was being saved', async () => {
    const { keeper, store, account } = await connected()
    plugin.last.input.listener.status({ state: 'blocked' })
    await passed(0)
    const held = Promise.withResolvers<void>()
    vi.spyOn(store, 'change').mockReturnValue(held.promise)
    const retried = keeper.retry(account)
    await passed(0)
    keeper.stop()
    held.resolve()
    await retried
    await passed(60_000)
    expect(plugin.tries).toHaveLength(1)
  })

  it('deletes the login of a bot that was deleted before it started', async () => {
    await connected()
    const { keeper } = await startOrca([])
    await keeper.forgetBot('bot-1')
    await vi.waitFor(() => expect(existsSync(join(folder, 'accounts.enc'))).toBe(false))
    expect(cleared).toHaveLength(1)
  })

  it('says that a disconnect did not work, and changes nothing', async () => {
    const { keeper, account } = await connected()
    const file = join(folder, 'accounts.enc')
    const unreadable = `sealed:${Buffer.from('{').toString('hex')}`
    writeFileSync(file, unreadable)
    await expect(keeper.disconnect(account)).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe(unreadable)
    expect(keeper.list()).toMatchObject([{ account, state: 'connected' }])
    expect(plugin.last.closed).toBe(false)
  })

  it('does not take a login again while its removed connection still closes', async () => {
    const { keeper, account } = await connected()
    const closing = Promise.withResolvers<void>()
    plugin.onClose = () => closing.promise
    await keeper.disconnect(account)
    const again = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    expect(await keeper.connect(again)).toEqual({ ok: false, reason: 'in-use' })
    closing.resolve()
    await vi.waitFor(() => expect(keeper.list()).toEqual([]))
    expect(await keeper.connect(again)).toMatchObject({ ok: true })
    expect(plugin.mostOpen).toBe(1)
  })

  it('leaves no row of a first login when the plugin stops meanwhile', async () => {
    const { keeper, store } = await startOrca()
    const result = keeper.connect({ ...APP, botId: 'bot-1', login: { token: 'first' } })
    plugin.stop()
    expect(await result).toMatchObject({ ok: false, reason: 'plugin-stopped' })
    await vi.waitFor(() => expect(store.rows).toEqual({}))
    expect(existsSync(join(folder, 'accounts.enc'))).toBe(false)
  })

  /** The accounts as the app starts them, with the real plugin service and the real deletion of a bot. */
  async function startApp() {
    vi.resetModules()
    await setTestSecrets()
    const { installChatAppAccounts } =
      await import('../../startup/plugin-startup/install-chat-app-accounts')
    const { BotController } = await import('../../bots/core/bot-controller')
    const { localBotHomeFilesystem } = await import('../../bots/workspaces/bot-home')
    const { uninstallInstalledPlugin } = await import('../installation/plugin-uninstall')
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    const { chatAppAccountsPath } = await import('./chat-app-account-store')
    const { PluginService } = await import('../plugin-service')
    const bots = [makeTestBot({ id: 'bot-1', folder: 'scout' })]
    const store = {
      getBots: () => bots,
      removeBot: () => bots.splice(0),
      getSettings: () => ({}),
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      flushPendingOrThrowAsync: async () => undefined
    }
    const messaging: Partial<BotMessagingHosts> = {}
    const runtime = { parts: { bots: messaging }, notifyBotsChanged: vi.fn() }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the accounts read only these members.
    installChatAppAccounts(runtime as never, store as never, folder)
    const host = messaging.chatAppHostLifecycle!
    // An update took the chat app out of the plugin; its accounts are still saved.
    const installed = await installTestPlugin(folder, { id: 'my-app' }, {})
    const service = new PluginService({
      userDataPath: folder,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => ({ [installed.pluginKey]: installed.consentFingerprint }),
      getDevPluginPaths: () => []
    })
    await service.initialize()
    const approved = () => service.findApprovedPlugin(installed.pluginKey, true)
    const { findApprovedPlugin, ...rest } = plugin.service
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slot calls only these members.
    bindChatAppPlugins({
      ...rest,
      findApprovedPlugin: (key: string) => approved() && findApprovedPlugin(key)
    } as never)
    const connect = async (token: string) => {
      const started = await host.ensureStarted()
      if (started.status !== 'ready') {
        throw new Error(started.status)
      }
      plugin.me = { id: token, name: token }
      return started.host.connect({
        pluginKey: installed.pluginKey,
        app: 'my-app',
        botId: 'bot-1',
        login: { token }
      })
    }
    const deps = {
      getStore: () => store,
      notifyBotsWritten: () => undefined,
      forgetLogins: host.forgetBot,
      deleteBotAutomations: async () => undefined,
      botsRoot: () => folder,
      slackIconsRoot: () => folder,
      filesystem: localBotHomeFilesystem
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleting a bot calls only these members.
    const controller = new BotController(deps as never)
    quitOrca = async () => host.stop()
    return {
      bots,
      connect,
      deps,
      file: chatAppAccountsPath(folder),
      service,
      deleteBot: () => controller.delete({ botId: 'bot-1', deleteFolder: true }),
      uninstall: () =>
        uninstallInstalledPlugin({
          pluginService: service,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: uninstalling only clears the plugin's settings.
          store: { getSettings: () => ({}), updateSettings: () => undefined } as never,
          pluginKey: installed.pluginKey
        })
    }
  }

  // Else a login stays behind with nobody left to delete it, and connects when it is installed again.
  it('uninstalls a plugin with every login, also one that came while it waited for its turn', async () => {
    const { connect, file, service, uninstall } = await startApp()
    expect(await connect('first')).toMatchObject({ ok: true })
    const held = Promise.withResolvers<void>()
    const reconcile = service.contentPacks.reconcile.bind(service.contentPacks)
    vi.spyOn(service.contentPacks, 'reconcile').mockImplementationOnce(async (...args) => {
      await held.promise
      return reconcile(...args)
    })
    const refreshed = service.refresh()
    const uninstalled = uninstall()
    expect(await connect('second')).toMatchObject({ ok: true })
    held.resolve()
    await refreshed
    expect(await uninstalled).toBe(true)
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    expect(plugin.tries.map(({ closed }) => closed)).toEqual([true, true])
  })

  it('stops an uninstall and a deletion while the logins cannot be deleted', async () => {
    const { bots, deleteBot, file, service, uninstall } = await startApp()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `sealed:${Buffer.from('{').toString('hex')}`)
    const { LazyPluginWorkerController } = await import('../workers/lazy-plugin-worker-controller')
    const stopped = vi.spyOn(LazyPluginWorkerController.prototype, 'deactivate')
    const changed = vi.fn()
    service.onChanged(changed)
    await expect(uninstall()).rejects.toThrow('could not be deleted')
    expect(service.findApprovedPlugin('samples.my-app')).not.toBeNull()
    expect(stopped).not.toHaveBeenCalled()
    // An account that asked meanwhile waits for this.
    expect(changed).toHaveBeenCalled()
    await expect(deleteBot()).rejects.toThrow('could not be deleted')
    expect(bots).toHaveLength(1)
  })

  it('deletes a bot with every login, and lets none in while it is being deleted', async () => {
    const { bots, connect, deleteBot, deps, file } = await startApp()
    expect(await connect('first')).toMatchObject({ ok: true })
    const home = join(folder, 'scout')
    mkdirSync(home)
    writeFileSync(join(home, 'bot.json'), '{"id":"another"}')
    await expect(deleteBot()).rejects.toThrow('bot_folder_not_owned')
    expect(plugin.last.closed).toBe(false)
    rmSync(home, { recursive: true })
    let late: unknown
    deps.deleteBotAutomations = async () => {
      late = await connect('second')
    }
    await deleteBot()
    expect(late).toEqual({ ok: false, reason: 'gone' })
    expect(bots).toEqual([])
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    expect(plugin.tries.map(({ closed }) => closed)).toEqual([true])
  })

  it('finishes a removal at the next start of the app, and does not connect meanwhile', async () => {
    const { keeper, store, account, wakeUp } = await connected()
    clearFails = true
    await keeper.disconnect(account)
    wakeUp()
    await keeper.retry(account)
    expect(await keeper.signInAgain(account, { token: 'second' })).toMatchObject({ ok: false })
    await passed(60_000)
    expect(keeper.list()).toMatchObject([{ account, state: 'removing', text: 'disk is full' }])
    await store.update(account, { halted: undefined })
    // An older Orca may write this back without `leaving`.
    const [left] = Object.values(store.rows)
    expect(left).toMatchObject({ halted: { state: 'signed-out' } })
    expect(left?.login).toEqual({})
    await quitOrca()

    vi.resetModules()
    const { installChatAppHost } = await import('./chat-app-host-install')
    const { chatAppAccountsPath } = await import('./chat-app-account-store')
    const { PluginKvStore } = await import('../storage/plugin-storage-store')
    const { getPluginsDataDir } = await import('../discovery/plugin-discovery')
    const file = chatAppAccountsPath(folder)
    mkdirSync(dirname(file), { recursive: true })
    copyFileSync(join(folder, 'accounts.enc'), file)
    await setTestSecrets()
    const data = new PluginKvStore(getPluginsDataDir(folder), 'acme.my-app', 'storage.json')
    data.set(`${account}/room`, 1)
    data.set('own', 1)
    const host = installChatAppHost({
      userDataPath: folder,
      deps: { botExists: () => true, botBeingDeleted: () => false, received: async () => undefined }
    })
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    expect(data.keys()).toEqual(['own'])
    expect(plugin.tries).toHaveLength(1)
    host.stop()
  })

  // Quitting while the connection still closes; the next start would try the login again.
  it('saves that it must stay out before the connection is closed', async () => {
    const { store, keeper, account } = await connected()
    const closing = Promise.withResolvers<void>()
    plugin.onClose = () => closing.promise
    plugin.last.input.listener.status({ state: 'blocked' })
    await passed(0)
    await store.change((rows) => rows)
    expect(Object.values(store.rows)).toMatchObject([{ halted: { state: 'blocked' } }])
    expect(plugin.last.closed).toBe(false)
    // Not beside the one that still closes.
    await keeper.retry(account)
    await passed(1_000)
    expect(plugin.tries).toHaveLength(1)
    closing.resolve()
    await vi.waitFor(() => expect(keeper.list()).toMatchObject([{ state: 'connected' }]))
    expect(plugin.mostOpen).toBe(1)
  })

  it('comes back in at the next start too when the owner was faster than the disk', async () => {
    const { store, keeper, account } = await connected()
    plugin.last.input.listener.status({ state: 'blocked' })
    await passed(0)
    expect(keeper.list()).toMatchObject([{ state: 'blocked' }])
    await keeper.retry(account)
    await store.change((rows) => rows)
    expect(Object.values(store.rows)[0]).not.toHaveProperty('halted.state')
  })

  it('opens nothing when Orca quits while it starts', async () => {
    await connected()
    const { ChatAppConnectionKeeper } = await import('./chat-app-connection-keeper')
    const { ChatAppAccountStore } = await import('./chat-app-account-store')
    await quitOrca()
    const keeper = new ChatAppConnectionKeeper({
      store: new ChatAppAccountStore(join(folder, 'accounts.enc')),
      botExists: () => true,
      botBeingDeleted: () => false,
      received: async () => undefined,
      clearPluginData: () => undefined
    })
    const started = keeper.start()
    keeper.stop()
    await started
    await passed(1_000)
    expect(plugin.tries).toHaveLength(1)
  })

  it('leaves the accounts of a bot it does not know alone', async () => {
    await connected()
    const { keeper } = await startOrca(['bot-2'])
    await passed(60_000)
    expect(plugin.tries).toHaveLength(1)
    expect(keeper.list()).toEqual([])
    expect(existsSync(join(folder, 'accounts.enc'))).toBe(true)
  })

  // Every fault found in this code so far was two of these at once, or a stop between two steps.
  it('never has two connections, and does what the file says, whatever comes together', async () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      await playAtRandom(seed)
    }
  })

  async function playAtRandom(seed: number): Promise<void> {
    let state = seed
    const random = (below: number): number => {
      state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9
      return ((state ^ (state >>> 13)) >>> 0) % below
    }
    const later = () => new Promise<void>((resolve) => setTimeout(resolve, random(4) * 200))
    const input = (token: string) => ({ ...APP, botId: 'bot-1', login: { token } })
    let faults = true
    plugin = new FakePlugin()
    rmSync(join(folder, 'accounts.enc'), { force: true })
    const { keeper, store, wakeUp } = await startOrca()
    const change = store.change.bind(store)
    const disk = vi.spyOn(store, 'change').mockImplementation(async (edit) => {
      await later()
      if (faults && random(5) === 0) {
        throw new Error('disk is full')
      }
      await change(edit)
    })
    plugin.onConnect = async ({ login, signal }) => {
      await later()
      // Two logins of one account: `a1` and `a2`.
      plugin.me = { id: login.token![0]!, name: 'Scout' }
      if (signal?.aborted || (faults && random(4) === 0)) {
        throw new Error('no network')
      }
    }
    plugin.onClose = later
    const check = (when: string): void => {
      const open = plugin.tries.filter(({ closed }) => !closed)
      const twice = (names: (string | undefined)[]) =>
        names.some((name, index) => name !== undefined && names.indexOf(name) !== index)
      expect(
        [
          twice(open.map((entry) => entry.input.account)),
          twice(open.map((entry) => entry.input.login.token)),
          twice(open.map((entry) => entry.started))
        ],
        `seed ${seed} ${when}: two connections`
      ).toEqual([false, false, false])
    }
    /** Accounts the owner was told are connected, less those they were told are gone. */
    const wanted = new Set<string>()
    const account = () => [...wanted][random(wanted.size)] ?? 'none'
    const taken = (result: { ok: boolean; account?: string }) =>
      result.ok && wanted.add(result.account!)
    const token = () => ['a1', 'a2', 'b1', 'c1'][random(4)]!
    const actions: Record<string, () => unknown> = {
      connect: () => keeper.connect(input(token())).then(taken),
      again: () => keeper.signInAgain(account(), { token: token() }),
      retry: () => keeper.retry(account()),
      disconnect: () => {
        const gone = account()
        return keeper.disconnect(gone).then(() => wanted.delete(gone))
      },
      forget: () => random(4) === 0 && keeper.forgetBot('bot-1').then(() => wanted.clear()),
      uninstall: () =>
        random(4) === 0 && keeper.forgetPlugin('acme.my-app').then(() => wanted.clear()),
      wake: wakeUp,
      crash: () => plugin.tries.length > 0 && plugin.crash(),
      start: () => plugin.startAgain(),
      blocked: () => plugin.tries.at(-1)?.input.listener.status({ state: 'blocked' }),
      lost: () => plugin.tries.at(-1)?.input.listener.status({ state: 'disconnected' }),
      clearing: () => (clearFails = !clearFails)
    }
    const steps: string[] = []
    const read = quitOrca
    quitOrca = () => {
      disk.mockRestore()
      return read()
    }
    const act = async (): Promise<void> => {
      const name = Object.keys(actions)[random(Object.keys(actions).length)]!
      steps.push(name)
      void Promise.resolve(actions[name]!()).catch(() => undefined)
      await settle(random(3) * 150)
      check(steps.join(' '))
    }
    for (let count = 0; count < 25; count += 1) {
      await act()
    }
    if (seed % 2 === 0) {
      faults = false
      clearFails = false
      plugin.startAgain()
      for (let count = 0; count < 40; count += 1) {
        await settle(60_000)
        // Behind every write that has begun.
        await change((rows) => rows)
      }
      check('after everything')
      const rows = Object.values(store.rows)
      const list = keeper.list()
      const when = `seed ${seed} ${steps.join(' ')}`
      expect(
        rows.filter(({ leaving }) => leaving),
        when
      ).toEqual([])
      expect(
        rows.filter((row) => !wanted.has(row.account)),
        when
      ).toEqual([])
      expect(rows, when).toHaveLength(wanted.size)
      expect(list.map((entry) => entry.account).sort(), when).toEqual(
        rows.map((row) => row.account).sort()
      )
      const open = plugin.tries.filter(({ closed }) => !closed)
      expect(open.map((entry) => entry.input.account).sort(), when).toEqual(
        list
          .filter((entry) => entry.state === 'connected')
          .map((entry) => entry.account)
          .sort()
      )
      for (const { state: shown, account: id } of list) {
        const halted = rows.find((row) => row.account === id)?.halted?.state
        expect(shown, when).toBe(halted ?? 'connected')
      }
    }
    keeper.stop()
    const tries = plugin.tries.length
    for (let count = 0; count < 10; count += 1) {
      await settle(1_000)
      await change((rows) => rows)
    }
    expect(
      plugin.tries.filter(({ closed }) => !closed),
      `seed ${seed} after the end`
    ).toEqual([])
    expect(plugin.tries.length - tries, `seed ${seed} opened after the end`).toBe(0)
  }

  /** Lets time pass and the disk finish. */
  async function settle(ms: number): Promise<void> {
    await passed(ms)
    await new Promise((resolve) => setImmediate(resolve))
  }

  it('does nothing while the switch is off', async () => {
    await connected()
    vi.resetModules()
    vi.stubEnv('ORCA_CHAT_APP_PLUGINS', '')
    const { installChatAppHost } = await import('./chat-app-host-install')
    const host = installChatAppHost({
      userDataPath: folder,
      deps: { botExists: () => true, botBeingDeleted: () => false, received: async () => undefined }
    })
    expect(await host.ensureStarted()).toEqual({ status: 'off' })
  })
})
