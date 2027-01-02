import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { BotController } from '../../bots/core/bot-controller'
import type { BotMessagingHosts } from '../../runtime/agent-session/bots/bot-removal'
import { installTestPlugin } from '../plugin-service.test-fixture'
import {
  APP,
  chatAppTestWorld,
  emptyInbox,
  noConversations
} from './chat-app-accounts.test-fixture'

describe('Removing the accounts of a chat app', () => {
  const world = chatAppTestWorld()

  it.each(['disconnect', 'delete the bot', 'uninstall'])(
    'leaves no login behind: %s',
    async (way) => {
      const { keeper, account } = await world.connected({ token: 'xoxo-secret' })
      const wasOpen: boolean[] = []
      vi.spyOn(emptyInbox, 'leave').mockImplementation(async () => {
        wasOpen.push(!world.plugin.last.closed)
      })
      const file = join(world.folder, 'accounts.enc')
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
      // Else what stands in the chat for its open questions stays there for good.
      expect(wasOpen).toEqual([true])
      expect(world.plugin.last.closed).toBe(true)
      expect(existsSync(file)).toBe(false)
      expect(world.cleared).toEqual([`acme.my-app ${account}`])
    }
  )

  it('is no doing of whoever connected it, when it goes later', async () => {
    world.bot = makeTestBot({ id: 'bot-1' })
    const { keeper } = await world.startOrca()
    const { runWithActiveRpcCaller, getActiveRpcActor } =
      await import('../../runtime/rpc/callers/active-call')
    const by: ReturnType<typeof getActiveRpcActor>[] = []
    world.onListed = () => void by.push(getActiveRpcActor())
    const input = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    const connect = () => keeper.connect(input)
    await runWithActiveRpcCaller(
      { kind: 'desktop' },
      connect,
      undefined,
      undefined,
      false,
      undefined,
      'usr_cleo'
    )
    await keeper.forgetPlugin('acme.my-app')
    await vi.waitFor(() => expect(world.bot?.pluginAccounts).toEqual([]))
    expect([by[0], by.at(-1)]).toEqual([{ kind: 'teammate', accountId: 'usr_cleo' }, undefined])
  })

  it('leaves nothing of a first login that cannot be saved', async () => {
    const { keeper, store } = await world.startOrca()
    const input = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    const change = vi.spyOn(store, 'change').mockRejectedValueOnce(new Error('disk is full'))
    expect(await keeper.connect(input)).toMatchObject({ ok: false, reason: 'not-saved' })
    expect(world.plugin.tries).toHaveLength(0)
    world.plugin.onConnect = () => void change.mockRejectedValueOnce(new Error('disk is full'))
    expect(await keeper.connect(input)).toMatchObject({ ok: false, reason: 'not-saved' })
    expect(world.plugin.last.closed).toBe(true)
    await vi.waitFor(() => expect(store.rows).toEqual({}))
    expect(world.cleared).toEqual([`acme.my-app ${world.plugin.last.input.account}`])
    world.plugin.onConnect = () => undefined
    expect(await keeper.connect(input)).toMatchObject({ ok: true })
  })

  // A plugin installed again would find the login and connect with it.
  it.each(['uninstalled while connecting', 'uninstalled while saving', 'quit while connecting'])(
    'keeps no login when %s',
    async (what) => {
      const { keeper, store } = await world.startOrca()
      const held = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      const hold = () => {
        reached.resolve()
        return held.promise
      }
      world.plugin.onConnect = hold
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
      expect(world.plugin.tries.map(({ closed }) => closed)).toEqual([true])
    }
  )

  it('deletes the login of a bot that was deleted before it started', async () => {
    await world.connected()
    const { keeper } = await world.startOrca([])
    await keeper.forgetBot('bot-1')
    await vi.waitFor(() => expect(existsSync(join(world.folder, 'accounts.enc'))).toBe(false))
    expect(world.cleared).toHaveLength(1)
  })

  it('says that a disconnect did not work, and changes nothing', async () => {
    const { keeper, account } = await world.connected()
    const file = join(world.folder, 'accounts.enc')
    const unreadable = `sealed:${Buffer.from('{').toString('hex')}`
    writeFileSync(file, unreadable)
    await expect(keeper.disconnect(account)).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe(unreadable)
    expect(keeper.list()).toMatchObject([{ account, state: 'connected' }])
    expect(world.plugin.last.closed).toBe(false)
  })

  it('does not take a login again while its removed connection still closes', async () => {
    const { keeper, account } = await world.connected()
    const closing = Promise.withResolvers<void>()
    world.plugin.onClose = () => closing.promise
    await keeper.disconnect(account)
    const again = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    expect(await keeper.connect(again)).toEqual({ ok: false, reason: 'in-use' })
    closing.resolve()
    await vi.waitFor(() => expect(keeper.list()).toEqual([]))
    expect(await keeper.connect(again)).toMatchObject({ ok: true })
    expect(world.plugin.mostOpen).toBe(1)
  })

  it('leaves no row of a first login when the plugin stops meanwhile', async () => {
    const { keeper, store } = await world.startOrca()
    const result = keeper.connect({ ...APP, botId: 'bot-1', login: { token: 'first' } })
    world.plugin.stop()
    expect(await result).toMatchObject({ ok: false, reason: 'plugin-stopped' })
    await vi.waitFor(() => expect(store.rows).toEqual({}))
    expect(existsSync(join(world.folder, 'accounts.enc'))).toBe(false)
  })

  /** The accounts as the app starts them, with the real plugin service and the real deletion of a bot. */
  async function startApp() {
    vi.resetModules()
    await world.setTestSecrets()
    const { installChatAppAccounts } =
      await import('../../startup/plugin-startup/install-chat-app-accounts')
    const { BotController: Controller } = await import('../../bots/core/bot-controller')
    const { localBotHomeFilesystem } = await import('../../bots/workspaces/bot-home')
    const { uninstallInstalledPlugin } = await import('../installation/plugin-uninstall')
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    const { chatAppAccountsPath } = await import('./chat-app-account-store')
    const { PluginService } = await import('../plugin-service')
    const { BOT_PLUGIN_METHODS } =
      await import('../../runtime/rpc/methods/bots/connectors/bots-plugin')
    const bots = [makeTestBot({ id: 'bot-1', folder: 'scout' })]
    const store = {
      getBots: () => bots,
      saveBot: (bot: Bot) => (bots[0] = bot),
      removeBot: () => bots.splice(0),
      getSettings: () => ({}),
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      flushPendingOrThrowAsync: async (): Promise<void> => undefined,
      parts: { bots: { getBotOfferRow: () => undefined } }
    }
    const messaging: Partial<BotMessagingHosts> = {}
    const runtime = {
      parts: {
        bots: Object.assign(messaging, {
          notifyBotsChanged: vi.fn(),
          records: {
            list: () => [],
            update: (...input: Parameters<BotController['update']>) => controller.update(...input)
          }
        }),
        chatHost: { ensureStructuredAgentSessionHost: async () => null }
      }
    }
    const host = () => messaging.chatAppHostLifecycle!
    const start = () => {
      messaging.chatAppHostLifecycle?.stop()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the accounts read only these members.
      installChatAppAccounts(runtime as never, store as never, world.folder)
    }
    start()
    // An update took the chat app out of the plugin; its accounts are still saved.
    const installed = await installTestPlugin(world.folder, { id: 'my-app' }, {})
    const service = new PluginService({
      userDataPath: world.folder,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => ({ [installed.pluginKey]: installed.consentFingerprint }),
      getDevPluginPaths: () => []
    })
    await service.initialize()
    const approved = () => service.findApprovedPlugin(installed.pluginKey, true)
    const { findApprovedPlugin, ...rest } = world.plugin.service
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slot calls only these members.
    bindChatAppPlugins({
      ...rest,
      findApprovedPlugin: (key: string) => approved() && findApprovedPlugin(key)
    } as never)
    const connect = async (token: string, name = token) => {
      const started = await host().ensureStarted()
      if (started.status !== 'ready') {
        throw new Error(started.status)
      }
      world.plugin.me = { id: token, name }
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
      forgetLogins: (botId: string) => host().forgetBot(botId),
      deleteBotAutomations: async () => undefined,
      botsRoot: () => world.folder,
      slackIconsRoot: () => world.folder,
      filesystem: localBotHomeFilesystem
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleting a bot calls only these members.
    const controller: BotController = new Controller(deps as never)
    world.quitOrca = async () => host().stop()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only the runtime.
    const context = { runtime } as never
    const call = async (method: string, params: object): Promise<unknown> => {
      const { handler } = BOT_PLUGIN_METHODS.find(({ name }) => name === `bots.plugin.${method}`)!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test passes what its method takes.
      return handler({ botId: 'bot-1', ...params } as never, context)
    }
    return {
      bots,
      store,
      call,
      changed: runtime.parts.bots.notifyBotsChanged,
      disconnect: (accountId: string) => call('disconnect', { accountId }),
      update: runtime.parts.bots.records.update,
      host,
      start,
      connect,
      deps,
      file: chatAppAccountsPath(world.folder),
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
    expect(world.plugin.tries.map(({ closed }) => closed)).toEqual([true, true])
  })

  // The people of an account must neither outlive it nor reach another one.
  it('lists an account and its people in the record of the bot until it is disconnected', async () => {
    const { bots, connect, disconnect, update } = await startApp()
    await connect('first')
    await connect('a/b:c')
    const [first, second] = bots[0]!.pluginAccounts!
    expect(first).toEqual({
      id: 'samples.my-app/my-app/chat.example.com/first',
      pluginKey: 'samples.my-app',
      appName: 'My App',
      name: 'first'
    })
    expect(second!.id).toBe('samples.my-app/my-app/chat.example.com/a%2Fb%3Ac')
    // As Who can ask adds them.
    const maya = { id: 'maya', name: 'Maya', source: 'plugin' }
    const members = [first!, second!].map(({ id }) => ({ ...maya, workspaceId: id }))
    await update('bot-1', { addMembers: members })
    await disconnect(first!.id)
    await vi.waitFor(() => expect(bots[0]!.pluginAccounts).toEqual([second]))
    expect(bots[0]!.members).toEqual([members[1]])
    // An add that was on its way lets nobody in.
    await update('bot-1', { addMembers: [members[0]!] })
    expect(bots[0]!.members).toEqual([members[1]])
    // Refused as in use until the login of before is deleted.
    await vi.waitFor(async () => expect(await connect('first')).toMatchObject({ ok: true }))
    expect(bots[0]!.pluginAccounts).toEqual([second, first])
  })

  it('lists the accounts again after a restart, and a deletion does not wait for that', async () => {
    const { bots, connect, deleteBot, file, start, update } = await startApp()
    await connect('first')
    const { pluginAccounts } = bots[0]!
    await update('bot-1', { pluginAccounts: [] })
    start()
    await vi.waitFor(() => expect(bots[0]!.pluginAccounts).toEqual(pluginAccounts))
    start()
    await deleteBot()
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
  })

  // The list is all that is left of an account once its login is gone, and its people hang on it.
  it('saves the list before the login goes, and can remove an account without a login', async () => {
    const { bots, connect, disconnect, file, store } = await startApp()
    await connect('first')
    const { pluginAccounts } = bots[0]!
    const listed = Promise.withResolvers<void>()
    store.flushPendingOrThrowAsync = () => listed.promise
    const removed = disconnect(pluginAccounts![0]!.id)
    await vi.waitFor(() => expect(bots[0]!.pluginAccounts).toEqual([]))
    await world.passed(1_000)
    expect(existsSync(file)).toBe(true)
    listed.resolve()
    await removed
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    bots[0] = { ...bots[0]!, pluginAccounts }
    await disconnect(pluginAccounts![0]!.id)
    expect(bots[0]!.pluginAccounts).toEqual([])
  })

  // Another copy of Orca may still read them, and every assistant has its logins there.
  it('replaces logins that it cannot read only when asked to, and with one that works', async () => {
    const { call, file } = await startApp()
    mkdirSync(dirname(file), { recursive: true })
    const unreadable = `sealed:${Buffer.from('{').toString('hex')}`
    writeFileSync(file, unreadable)
    const login = { pluginKey: 'samples.my-app', app: 'my-app', login: { token: 'first' } }
    expect(await call('connect', login)).toEqual({ ok: false, error: 'credentials_unreadable' })
    const replace = { ...login, replaceUnreadable: true }
    world.plugin.stop()
    expect(await call('connect', replace)).toMatchObject({ value: { reason: 'plugin-stopped' } })
    world.plugin.startAgain()
    world.plugin.onConnect = ({ listener }) => {
      listener.status({ state: 'signed-out', text: 'Unknown token' })
      throw new Error('no')
    }
    expect(await call('connect', replace)).toEqual({
      ok: true,
      value: { status: 'refused', reason: 'signed-out', message: 'Unknown token' }
    })
    world.plugin.onConnect = () => undefined
    const other = { ...replace, accountId: 'samples.my-app/my-app/chat.example.com/somebody' }
    expect(await call('connect', other)).toMatchObject({ value: { reason: 'other-bot' } })
    expect(readFileSync(file, 'utf8')).toBe(unreadable)

    expect(await call('connect', replace)).toMatchObject({ value: { status: 'pending' } })
    expect(readFileSync(file, 'utf8')).not.toBe(unreadable)
    expect(world.plugin.mostOpen).toBe(1)
  })

  it('does not bring a removed account back from a page that was left open', async () => {
    const { bots, call, connect, disconnect, file, host } = await startApp()
    await connect('first')
    const { pluginAccounts } = bots[0]!
    const accountId = pluginAccounts![0]!.id
    await disconnect(accountId)
    // Not the file: it is gone a moment before Orca has let go of the account.
    await vi.waitFor(async () =>
      expect(await host().ensureStarted()).toSatisfy(
        (started) => started.status === 'ready' && started.host.list().length === 0
      )
    )
    const again = {
      pluginKey: 'samples.my-app',
      app: 'my-app',
      login: { token: 'first' },
      accountId
    }
    expect(await call('connect', again)).toEqual({
      ok: true,
      value: { status: 'refused', reason: 'gone' }
    })
    expect(world.plugin.tries).toHaveLength(1)
    // Its login alone was lost; another account must not take its people over.
    bots[0] = { ...bots[0]!, pluginAccounts }
    const isOther = { ok: true, value: { status: 'refused', reason: 'other-bot' } }
    world.plugin.me = { id: 'other', name: 'Other' }
    expect(await call('connect', again)).toEqual(isOther)
    await world.passed(0)
    expect(bots[0]!.pluginAccounts).toEqual(pluginAccounts)
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    world.plugin.me = { id: 'first', name: 'first' }
    expect(await call('connect', again)).toMatchObject({ value: { status: 'pending', accountId } })
  })

  // A login typed into the fields of the version before would never fit.
  it('tells open pages when a plugin is updated or turned off', async () => {
    const { changed } = await startApp()
    changed.mockClear()
    world.plugin.stop()
    expect(changed).toHaveBeenCalledWith({ kinds: ['settings'] })
  })

  it('writes nothing while the switch is off', async () => {
    vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'off')
    const { bots, call, disconnect } = await startApp()
    const listed = { id: 'a', pluginKey: 'samples.my-app', appName: 'My App' }
    bots[0] = { ...bots[0]!, pluginAccounts: [listed] }
    const off = { ok: false, error: 'plugin_chat_off' }
    expect(await disconnect('a')).toEqual(off)
    expect(await call('people', { accountId: 'a', query: '' })).toEqual(off)
    expect(bots[0]!.pluginAccounts).toEqual([listed])
  })

  // Else whoever connects it next would become its owner.
  it('keeps an account whose login is lost, with its owner, while others come and go', async () => {
    const { bots, connect, disconnect } = await startApp()
    const lost = {
      id: 'samples.my-app/my-app/chat.example.com/lost',
      pluginKey: 'samples.my-app',
      appName: 'My App',
      owner: { id: 'maya' }
    }
    bots[0] = { ...bots[0]!, pluginAccounts: [lost] }
    await connect('first')
    const listed = () => bots[0]!.pluginAccounts!.map(({ id }) => id.split('/').at(-1))
    await vi.waitFor(() => expect(listed()).toEqual(['first', 'lost']))
    expect(bots[0].pluginAccounts).toContainEqual(lost)
    await disconnect(bots[0].pluginAccounts![0]!.id)
    await vi.waitFor(() => expect(listed()).toEqual(['lost']))
    await disconnect(lost.id)
    expect(listed()).toEqual([])
  })

  it('does not bring back an account that is removed during a try with a new login', async () => {
    const { bots, call, disconnect, file, host } = await startApp()
    await host().ensureStarted()
    const lost = 'samples.my-app/my-app/chat.example.com/lost'
    bots[0] = {
      ...bots[0]!,
      pluginAccounts: [{ id: lost, pluginKey: 'samples.my-app', appName: 'My App' }]
    }
    const [reached, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    world.plugin.me = { id: 'lost', name: 'lost' }
    world.plugin.onConnect = () => {
      reached.resolve()
      return held.promise
    }
    const login = { token: 'new' }
    const again = call('connect', {
      pluginKey: 'samples.my-app',
      app: 'my-app',
      login,
      accountId: lost
    })
    await reached.promise
    await disconnect(lost)
    held.resolve()
    expect(await again).toMatchObject({ value: { status: 'refused', reason: 'gone' } })
    expect(bots[0].pluginAccounts).toEqual([])
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
  })

  it('tells two accounts of one name apart', async () => {
    const { bots, connect } = await startApp()
    await connect('first', 'Scout')
    await connect('second', 'Scout')
    await connect('third')
    expect(bots[0]!.pluginAccounts!.map(({ name }) => name)).toEqual([
      'Scout (first chat.example.com)',
      'Scout (second chat.example.com)',
      'third'
    ])
  })

  it('deletes the logins of a deleted bot at once, also after its plugin crashed', async () => {
    const { connect, deleteBot, file } = await startApp()
    await connect('first')
    for (const wait of [1_000, 10_000, 60_000]) {
      world.plugin.crash()
      world.plugin.startAgain()
      await world.passed(wait)
    }
    await deleteBot()
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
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
    const home = join(world.folder, 'scout')
    mkdirSync(home)
    writeFileSync(join(home, 'bot.json'), '{"id":"another"}')
    await expect(deleteBot()).rejects.toThrow('bot_folder_not_owned')
    expect(world.plugin.last.closed).toBe(false)
    rmSync(home, { recursive: true })
    let late: unknown
    deps.deleteBotAutomations = async () => {
      late = await connect('second')
    }
    await deleteBot()
    expect(late).toEqual({ ok: false, reason: 'gone' })
    expect(bots).toEqual([])
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    expect(world.plugin.tries.map(({ closed }) => closed)).toEqual([true])
  })

  it('finishes a removal at the next start of the app, and does not connect meanwhile', async () => {
    const { keeper, store, account, wakeUp } = await world.connected()
    world.clearFails = true
    await keeper.disconnect(account)
    wakeUp()
    await keeper.retry(account)
    expect(await keeper.signInAgain(account, { token: 'second' })).toMatchObject({ ok: false })
    await world.passed(60_000)
    expect(keeper.list()).toMatchObject([{ account, state: 'removing', text: 'disk is full' }])
    await store.update(account, { halted: undefined })
    // An older Orca may write this back without `leaving`.
    const [left] = Object.values(store.rows)
    expect(left).toMatchObject({ halted: { state: 'signed-out' } })
    expect(left?.login).toEqual({})
    await world.quitOrca()

    vi.resetModules()
    const { installChatAppHost } = await import('./chat-app-host-install')
    const { chatAppAccountsPath } = await import('./chat-app-account-store')
    const { PluginKvStore } = await import('../storage/plugin-storage-store')
    const { getPluginsDataDir } = await import('../discovery/plugin-discovery')
    const file = chatAppAccountsPath(world.folder)
    mkdirSync(dirname(file), { recursive: true })
    copyFileSync(join(world.folder, 'accounts.enc'), file)
    await world.setTestSecrets()
    const data = new PluginKvStore(getPluginsDataDir(world.folder), 'acme.my-app', 'storage.json')
    data.set(`${account}/room`, 1)
    data.set('own', 1)
    const host = installChatAppHost({
      userDataPath: world.folder,
      deps: {
        botExists: () => true,
        botBeingDeleted: () => false,
        listAccounts: async () => undefined,
        ...noConversations
      }
    })
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    expect(data.keys()).toEqual(['own'])
    expect(world.plugin.tries).toHaveLength(1)
    host.stop()
  })
})
