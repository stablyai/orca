import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginService } from '../plugin-service'
import type { PluginWorkerChatHandle } from '../workers/parent-process/plugin-host-process-types'
import type {
  PluginChatConnectInput,
  PluginChatConnection
} from '../workers/parent-process/plugin-worker-chat-connections'

type FakeConnection = { input: PluginChatConnectInput; closed: boolean }

const SCOUT = { id: 'scout', name: 'Scout' }
const APP = { pluginKey: 'acme.my-app', app: 'my-app' }

/** The chat app and its plugin; it knows how many connections of a login are open at a time. */
class FakePlugin {
  tries: FakeConnection[] = []
  mostOpen = 0
  me = SCOUT
  /** Runs inside `connect`; throws to fail it. */
  onConnect: (input: PluginChatConnectInput) => void = () => undefined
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

  startAgain(): void {
    this.chat = this.newProcess()
    this.listeners.forEach((listener) => listener({ contentPacksChanged: false }))
  }

  private newProcess(): PluginWorkerChatHandle {
    return { apps: ['my-app'], connect: (input) => this.connect(input) }
  }

  private async connect(input: PluginChatConnectInput): Promise<PluginChatConnection> {
    const entry = { input, closed: false }
    this.tries.push(entry)
    this.mostOpen = Math.max(this.mostOpen, this.tries.filter(({ closed }) => !closed).length)
    try {
      this.onConnect(input)
    } catch (error) {
      entry.closed = true
      throw error
    }
    return {
      me: this.me,
      server: 'chat.example.com',
      limits: { text: { max: 4000, countIn: 'characters' } },
      start: () => undefined,
      send: async () => ({ kind: 'done' }),
      close: async () => void (entry.closed = true)
    }
  }
}

describe('ChatAppConnectionKeeper', () => {
  let folder: string
  let plugin: FakePlugin
  const cleared: string[] = []
  let quitOrca: () => Promise<unknown> = async () => undefined

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    vi.resetModules()
    vi.stubEnv('ORCA_CHAT_APP_PLUGINS', '1')
    folder = mkdtempSync(join(tmpdir(), 'orca-chat-apps-'))
    plugin = new FakePlugin()
    cleared.length = 0
  })
  afterEach(async () => {
    await quitOrca()
    quitOrca = async () => undefined
    vi.useRealTimers()
    vi.unstubAllEnvs()
    rmSync(folder, { recursive: true, force: true })
  })

  /** Orca starting on this folder; the saved accounts are the ones of the last run. */
  async function startOrca(bots = ['bot-1']) {
    await quitOrca()
    vi.resetModules()
    const { setSecretStore } = await import('#shared/secure-storage/secret-store')
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(`sealed:${Buffer.from(text).toString('hex')}`),
      decryptString: (sealed) => Buffer.from(sealed.toString().slice(7), 'hex').toString()
    })
    const { ChatAppConnectionKeeper } = await import('./chat-app-connection-keeper')
    const { ChatAppAccountStore } = await import('./chat-app-account-store')
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    const { publishSystemResume } = await import('../../power/system-power-lifecycle')
    const { notifyPluginRemoved } = await import('../installation/plugin-removal-events')
    bindChatAppPlugins(plugin.service)
    const store = new ChatAppAccountStore(join(folder, 'accounts.enc'))
    const keeper = new ChatAppConnectionKeeper({
      store,
      botExists: (botId) => bots.includes(botId),
      received: async () => undefined,
      clearPluginData: (pluginKey, account) => cleared.push(`${pluginKey} ${account}`)
    })
    await keeper.start()
    quitOrca = () => {
      keeper.stop()
      // Reads after every write that is still under way.
      return store.list()
    }
    return { keeper, wakeUp: publishSystemResume, uninstall: notifyPluginRemoved }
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
    await passed(30_000)
    wakeUp()
    await passed(3 * 60 * 60_000)
    expect(minutes).toEqual([0, 1, 6, 21, 81, 141])
    plugin.onConnect = () => undefined
    await keeper.retry(account)
    await passed(0)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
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
    const { keeper, account } = await connected()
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
    await startOrca()
    await passed(0)
    expect(plugin.last.input.login).toEqual({ token: 'first' })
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
      const { keeper, account, uninstall } = await connected({ token: 'xoxo-secret' })
      const file = join(folder, 'accounts.enc')
      expect(readFileSync(file, 'utf8')).not.toContain('xoxo-secret')
      if (way === 'disconnect') {
        await keeper.disconnect(account)
      } else if (way === 'delete the bot') {
        await keeper.forgetBot('bot-1')
      } else {
        uninstall('acme.my-app')
        await vi.waitFor(() => expect(keeper.list()).toEqual([]))
      }
      expect(plugin.last.closed).toBe(true)
      expect(existsSync(file)).toBe(false)
      expect(cleared).toEqual([`acme.my-app ${account}`])
    }
  )

  it('leaves the accounts of a bot it does not know alone', async () => {
    await connected()
    const { keeper } = await startOrca(['bot-2'])
    await passed(60_000)
    expect(plugin.tries).toHaveLength(1)
    expect(keeper.list()).toEqual([])
    expect(existsSync(join(folder, 'accounts.enc'))).toBe(true)
  })

  it('does nothing while the switch is off', async () => {
    await connected()
    vi.resetModules()
    vi.stubEnv('ORCA_CHAT_APP_PLUGINS', '')
    const { installChatAppHost } = await import('./chat-app-host-install')
    const host = installChatAppHost({
      userDataPath: folder,
      deps: { botExists: () => true, received: async () => undefined }
    })
    expect(await host.ensureStarted()).toEqual({ status: 'off' })
  })
})
