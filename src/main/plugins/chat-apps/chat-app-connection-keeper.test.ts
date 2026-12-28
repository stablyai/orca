import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
      await this.onConnect(input)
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
    const { ChatAppRemovals } = await import('./chat-app-removals')
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    const { publishSystemResume } = await import('../../power/system-power-lifecycle')
    const { notifyPluginRemoved } = await import('../installation/plugin-removal-events')
    bindChatAppPlugins(plugin.service)
    const store = new ChatAppAccountStore(join(folder, 'accounts.enc'))
    const keeper = new ChatAppConnectionKeeper({
      store,
      removals: new ChatAppRemovals(join(folder, 'removals')),
      botExists: (botId) => bots.includes(botId),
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
      return store.list()
    }
    return { keeper, store, wakeUp: publishSystemResume, uninstall: notifyPluginRemoved }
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
    const [saved] = await store.list()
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

  // Either way the app may throw out the connection that worked.
  it('tries a login once at a time, also from two windows', async () => {
    const { keeper, account } = await connected()
    plugin.onConnect = () => passed(0).then(() => undefined)
    const login = { token: 'second' }
    const results = await Promise.all([
      keeper.signInAgain(account, login),
      keeper.connect({ ...APP, botId: 'bot-1', login })
    ])
    expect(results).toEqual([
      { ok: true, account },
      { ok: false, reason: 'in-use' }
    ])
    expect(plugin.mostOpen).toBe(1)
  })

  it('goes on with the old login when the new one cannot be saved', async () => {
    const { keeper, store, account } = await connected()
    plugin.me = { id: 'scout', name: 'New name' }
    const save = vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('disk is full'))
    await expect(keeper.signInAgain(account, { token: 'second' })).rejects.toThrow('disk is full')
    await passed(0)
    expect(save.mock.calls.map(([{ login }]) => login.token)).toEqual(['second', 'first'])
    expect(plugin.last).toMatchObject({ closed: false, input: { login: { token: 'first' } } })
    expect(plugin.mostOpen).toBe(1)
    await startOrca()
    await passed(0)
    expect(plugin.last.input.login).toEqual({ token: 'first' })
  })

  it('leaves nothing of a first login that cannot be saved', async () => {
    const { keeper, store } = await startOrca()
    vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('disk is full'))
    const input = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    await expect(keeper.connect(input)).rejects.toThrow('disk is full')
    expect(plugin.last.closed).toBe(true)
    expect(cleared).toEqual([`acme.my-app ${plugin.last.input.account}`])
    expect(await keeper.connect(input)).toMatchObject({ ok: true })
  })

  // A plugin installed again would find the login and connect with it.
  it.each([
    ['uninstalled', 'connecting'],
    ['uninstalled', 'saving'],
    ['quit', 'connecting']
  ])('keeps no login when %s while %s', async (what, when) => {
    const { keeper, store, uninstall } = await startOrca()
    const held = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    const hold = () => {
      reached.resolve()
      return held.promise
    }
    if (when === 'connecting') {
      plugin.onConnect = hold
    } else {
      const save = store.save.bind(store)
      vi.spyOn(store, 'save').mockImplementation((record) => hold().then(() => save(record)))
    }
    const result = keeper.connect({ ...APP, botId: 'bot-1', login: { token: 'first' } })
    await reached.promise
    if (what === 'quit') {
      keeper.stop()
    } else {
      uninstall('acme.my-app')
    }
    held.resolve()
    expect(await result).toEqual({ ok: false, reason: 'gone' })
    await vi.waitFor(() => expect(keeper.list()).toEqual([]))
    expect(await store.list()).toEqual([])
    expect(plugin.tries.map(({ closed }) => closed)).toEqual([true])
  })

  it('does not connect after Orca quit, also when a retry was being saved', async () => {
    const { keeper, store, account } = await connected()
    plugin.last.input.listener.status({ state: 'blocked' })
    await passed(0)
    const held = Promise.withResolvers<void>()
    vi.spyOn(store, 'save').mockReturnValue(held.promise)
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
    expect(existsSync(join(folder, 'accounts.enc'))).toBe(false)
    expect(cleared).toHaveLength(1)
  })

  it('finishes a removal that failed at the next start, and does not connect meanwhile', async () => {
    const { keeper, account, wakeUp } = await connected()
    const file = join(folder, 'accounts.enc')
    const saved = readFileSync(file)
    writeFileSync(file, 'unreadable')
    clearFails = true
    await expect(keeper.disconnect(account)).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe('unreadable')
    writeFileSync(file, saved)
    wakeUp()
    await keeper.retry(account)
    expect(await keeper.signInAgain(account, { token: 'second' })).toMatchObject({ ok: false })
    await passed(60_000)
    expect(keeper.list()).toMatchObject([{ account, state: 'removing' }])

    // The login goes this time, what the plugin saved only at the start after it.
    for (const accounts of [1, 0]) {
      const next = await startOrca()
      expect(next.keeper.list()).toHaveLength(accounts)
      await vi.waitFor(() => expect(existsSync(file)).toBe(false))
      clearFails = false
    }
    await vi.waitFor(() => expect(cleared).toEqual([`acme.my-app ${account}`]))
    await vi.waitFor(() => expect(readdirSync(join(folder, 'removals'))).toEqual([]))
    expect(plugin.tries).toHaveLength(1)
  })

  // Quitting while the connection still closes; the next start would try the login again.
  it('saves that it must stay out before the connection is closed', async () => {
    const { store } = await connected()
    const closing = Promise.withResolvers<void>()
    plugin.onClose = () => closing.promise
    plugin.last.input.listener.status({ state: 'blocked' })
    expect(await store.list()).toMatchObject([{ halted: { state: 'blocked' } }])
    expect(plugin.last.closed).toBe(false)
    closing.resolve()
  })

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
