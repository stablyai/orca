import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import {
  APP,
  chatAppTestWorld,
  emptyInbox,
  emptyOutbox,
  FakePlugin,
  noConversations,
  noPresses,
  SCOUT
} from './chat-app-accounts.test-fixture'
import type { ChatAppAccount, ChatAppHalt } from './chat-app-account-store'

describe('ChatAppConnectionKeeper', () => {
  const world = chatAppTestWorld()

  // Trying a wrong login again and again gets an account locked, and the crash loop hides the reason.
  it('waits for the owner after a wrong login, also after a wake-up and a restart', async () => {
    const { wakeUp } = await world.connected()
    world.plugin.onConnect = ({ listener }) => {
      listener.status({ state: 'signed-out', text: 'Token was revoked' })
      throw new Error('wrong login')
    }
    world.plugin.last.input.listener.status({ state: 'disconnected' })
    await world.passed(60 * 60_000)
    wakeUp()
    world.plugin.update()
    await world.passed(60 * 60_000)
    expect(world.plugin.tries).toHaveLength(2)

    const { keeper } = await world.startOrca()
    await world.passed(60 * 60_000)
    expect(world.plugin.tries).toHaveLength(2)
    const [saved] = keeper.list()
    expect(saved).toMatchObject({ state: 'signed-out', text: 'Token was revoked' })

    world.plugin.onConnect = () => undefined
    expect(await keeper.signInAgain(saved!.account, { token: 'second' })).toMatchObject({
      ok: true
    })
    expect(world.plugin.last.input).toMatchObject({
      account: saved!.account,
      login: { token: 'second' }
    })
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
    world.plugin.last.input.listener.status({ state: 'disconnected' })
    await world.passed(0)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
  })

  // Two connections of one login answer twice, or the app throws one of them out for good.
  it('comes back without end, with longer pauses and never two connections', async () => {
    await world.connected()
    const startedAt = performance.now()
    const at: number[] = []
    world.plugin.onConnect = () => {
      at.push(Math.round((performance.now() - startedAt) / 1000))
      throw new Error('no network')
    }
    world.plugin.last.input.listener.status({ state: 'disconnected' })
    await world.passed(12 * 60_000)
    expect(at).toEqual([0, 1, 6, 21, 81, 381, 681])
    expect(world.plugin.mostOpen).toBe(1)
  })

  it('replaces the connection when the computer wakes up, and does not sit out a pause', async () => {
    const { wakeUp, keeper } = await world.connected()
    wakeUp()
    await world.passed(0)
    expect(world.plugin.tries.map(({ closed }) => closed)).toEqual([true, false])
    world.plugin.onConnect = () => {
      throw new Error('no network')
    }
    world.plugin.last.input.listener.status({ state: 'disconnected' })
    await world.passed(100_000)
    const before = world.plugin.tries.length
    world.plugin.onConnect = () => undefined
    wakeUp()
    await world.passed(0)
    expect(world.plugin.tries).toHaveLength(before + 1)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
    expect(world.plugin.mostOpen).toBe(1)
  })

  it('connects again when the plugin has a new process, and not before', async () => {
    const { keeper } = await world.connected()
    world.plugin.crash()
    await world.passed(10 * 60_000)
    expect(world.plugin.tries).toHaveLength(1)
    expect(keeper.list()[0]).toMatchObject({ state: 'plugin-stopped' })
    world.plugin.startAgain()
    await world.passed(0)
    expect(world.plugin.tries).toHaveLength(2)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
  })

  it('waits for a replacement worker before retrying a block reported by the previous worker', async () => {
    const { keeper, account, store } = await world.connected()
    const closing = Promise.withResolvers<void>()
    world.plugin.onClose = () => closing.promise
    world.plugin.last.input.listener.status({ state: 'blocked' })
    await world.passed(0)
    await store.change((rows) => rows)
    expect(keeper.list()).toMatchObject([{ state: 'blocked' }])
    world.plugin.announceUpdate()
    closing.resolve()
    await world.passed(0)
    await store.change((rows) => rows)
    expect(keeper.list()).toMatchObject([{ state: 'blocked' }])

    world.plugin.startAgain()
    await vi.waitFor(() => expect(keeper.list()).toMatchObject([{ state: 'connected' }]))
    expect(world.plugin.last.input).toMatchObject({ account, login: { token: 'first' } })
    expect(world.plugin.mostOpen).toBe(1)
  })

  it('keeps a saved block across same-version restarts and records a new block after an upgrade', async () => {
    await world.connected()
    world.plugin.last.input.listener.status({ state: 'blocked', text: 'First block' })
    await world.passed(0)
    const { keeper } = await world.startOrca()
    world.plugin.startAgain()
    await world.passed(0)
    expect(keeper.list()).toMatchObject([{ state: 'blocked', text: 'First block' }])
    expect(world.plugin.tries).toHaveLength(1)

    world.plugin.onConnect = ({ listener }) =>
      listener.status({ state: 'blocked', text: 'New block' })
    world.plugin.update()
    await vi.waitFor(() =>
      expect(keeper.list()).toMatchObject([{ state: 'blocked', text: 'New block' }])
    )
    world.plugin.onConnect = () => {
      throw new Error('The new block must survive a restart')
    }
    const restarted = await world.startOrca()
    world.plugin.startAgain()
    await world.passed(60_000)
    expect(restarted.keeper.list()).toMatchObject([{ state: 'blocked', text: 'New block' }])
    expect(world.plugin.tries).toHaveLength(2)
  })

  // Each time such a login is tried, the plugin's other accounts lose their connection too.
  it('waits longer and longer with a login that hangs, also after a wake-up', async () => {
    const { wakeUp, keeper, account } = await world.connected()
    const startedAt = performance.now()
    const minutes: number[] = []
    world.plugin.onConnect = () => {
      minutes.push(Math.round((performance.now() - startedAt) / 60_000))
      world.hang()
    }
    world.plugin.last.input.listener.status({ state: 'disconnected' })
    await world.passed(15_000)
    wakeUp()
    await world.passed(3 * 60 * 60_000)
    expect(minutes).toEqual([0, 1, 6, 21, 81, 141])
    // An update may have repaired it.
    world.plugin.update()
    await world.passed(0)
    expect(minutes).toEqual([0, 1, 6, 21, 81, 141, 180])
    await world.passed(1_000)
    world.plugin.onConnect = () => undefined
    await keeper.retry(account)
    await world.passed(0)
    expect(keeper.list()[0]).toMatchObject({ state: 'connected' })
  })

  it('goes back to ordinary pauses once a login fails without hanging', async () => {
    const { wakeUp } = await world.connected()
    world.plugin.onConnect = world.hang
    world.plugin.last.input.listener.status({ state: 'disconnected' })
    await world.passed(30_000)
    const startedAt = performance.now()
    const at: number[] = []
    world.plugin.onConnect = () => {
      at.push(Math.round((performance.now() - startedAt) / 1000))
      throw new Error('no network')
    }
    await world.passed(10 * 60_000)
    expect(at).toEqual([30, 35, 50, 110, 410])
    wakeUp()
    await world.passed(0)
    expect(at.slice(5)).toEqual([600, 600])
  })

  it('shows a message that Orca could not read until it is started again', async () => {
    const { keeper } = await world.connected()
    const { listener } = world.plugin.last.input
    listener.refused({ chat: 'ops', why: 'too-long', detail: 'text: too big' })
    listener.status({ state: 'disconnected' })
    await world.passed(0)
    expect(keeper.list()[0]).toMatchObject({
      state: 'connected',
      refused: { chat: 'ops', why: 'too-long', count: 1 }
    })
  })

  // Who can ask and the running chats hang on the account; another bot must not inherit them.
  it('refuses a login of another bot and keeps the old one', async () => {
    const { keeper, store, account } = await world.connected()
    world.plugin.onConnect = ({ login }) => {
      world.plugin.me = login.token === 'other' ? { id: 'pip', name: 'Pip' } : SCOUT
    }
    expect(await keeper.signInAgain(account, { token: 'other' })).toEqual({
      ok: false,
      reason: 'other-bot',
      text: 'Pip'
    })
    await world.passed(0)
    expect(keeper.list()[0]).toMatchObject({ account, state: 'connected', me: SCOUT })
    expect(world.plugin.last).toMatchObject({ closed: false, input: { login: { token: 'first' } } })
    const [saved] = Object.values(store.rows)
    expect(saved).toMatchObject({ login: { token: 'first' } })
    expect(saved).not.toHaveProperty('halted')
    expect(world.plugin.mostOpen).toBe(1)
  })

  it('does not connect a login that another account already uses', async () => {
    const { keeper } = await world.connected()
    const same = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    expect(await keeper.connect(same)).toEqual({ ok: false, reason: 'in-use' })
    expect(world.plugin.tries).toHaveLength(1)
    const sameBot = { ...same, login: { token: 'second' } }
    expect(await keeper.connect(sameBot)).toEqual({ ok: false, reason: 'in-use' })
    expect(world.plugin.last.closed).toBe(true)
    expect(keeper.list()).toHaveLength(1)
  })

  // Either way the app may throw out the connection that worked.
  it('tries a login once at a time, also from two windows', async () => {
    const { keeper, account, wakeUp } = await world.connected()
    world.plugin.onConnect = () => {
      wakeUp()
      return world.passed(0).then(() => undefined)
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
    expect(world.plugin.mostOpen).toBe(1)
    expect(world.plugin.tries).toHaveLength(2)
  })

  // Its text differs, so only the account it connects as tells. Two would answer everything twice.
  // `blocked` is the app's word that Orca must stay out, whatever the reason.
  it.each([
    ['disconnected', 'connected'],
    ['blocked', 'blocked']
  ] as const)(
    'refuses a second login of an account; the first is %s by it and then %s',
    async (thrownOut, then) => {
      const { keeper, account } = await world.connected()
      const running = world.plugin.last
      const { started } = world.plugin
      world.plugin.onConnect = ({ login }) => {
        if (login.token === 'second') {
          running.input.listener.status({ state: thrownOut })
          running.closed = true
        }
      }
      const second = { ...APP, botId: 'bot-1', login: { token: 'second' } }
      expect(await keeper.connect(second)).toEqual({ ok: false, reason: 'in-use' })
      expect(world.plugin.tries[1]).toMatchObject({ input: { login: second.login }, closed: true })
      await world.passed(60_000)
      expect(keeper.list()).toMatchObject([{ account, state: then }])
      expect(world.plugin.started).toBe(then === 'connected' ? started + 1 : started)
    }
  )

  it('takes one of two logins of the same account that are tried together', async () => {
    const { keeper, store } = await world.startOrca()
    const tries = ['first', 'second'].map((token) =>
      keeper.connect({ ...APP, botId: 'bot-1', login: { token } })
    )
    const results = await Promise.all(tries)
    expect(results.map((result) => result.ok || result.reason).sort()).toEqual(['in-use', true])
    expect(world.plugin.started).toBe(1)
    await vi.waitFor(() => expect(Object.keys(store.rows)).toHaveLength(1))
    expect(world.plugin.tries.filter(({ closed }) => !closed)).toHaveLength(1)
  })

  it('goes on with the old login when the new one cannot be saved', async () => {
    const { keeper, store, account } = await world.connected()
    world.plugin.me = { id: 'scout', name: 'New name' }
    vi.spyOn(store, 'change').mockRejectedValueOnce(new Error('disk is full'))
    expect(await keeper.signInAgain(account, { token: 'second' })).toEqual({
      ok: false,
      reason: 'not-saved',
      text: 'disk is full'
    })
    await world.passed(0)
    expect(world.plugin.last).toMatchObject({ closed: false, input: { login: { token: 'first' } } })
    expect(world.plugin.mostOpen).toBe(1)
    await world.startOrca()
    await world.passed(0)
    expect(world.plugin.last.input.login).toEqual({ token: 'first' })
  })

  it('does not connect after Orca quit, also when a retry was being saved', async () => {
    const { keeper, store, account } = await world.connected()
    world.plugin.last.input.listener.status({ state: 'blocked' })
    await world.passed(0)
    const held = Promise.withResolvers<void>()
    vi.spyOn(store, 'change').mockReturnValue(held.promise)
    const retried = keeper.retry(account)
    await world.passed(0)
    keeper.stop()
    held.resolve()
    await retried
    await world.passed(60_000)
    expect(world.plugin.tries).toHaveLength(1)
  })

  // Quitting while the connection still closes; the next start would try the login again.
  it('saves that it must stay out before the connection is closed', async () => {
    const { store, keeper, account } = await world.connected()
    const closing = Promise.withResolvers<void>()
    world.plugin.onClose = () => closing.promise
    world.plugin.last.input.listener.status({ state: 'blocked' })
    await world.passed(0)
    await store.change((rows) => rows)
    expect(Object.values(store.rows)).toMatchObject([{ halted: { state: 'blocked' } }])
    expect(world.plugin.last.closed).toBe(false)
    // Not beside the one that still closes.
    await keeper.retry(account)
    await world.passed(1_000)
    expect(world.plugin.tries).toHaveLength(1)
    closing.resolve()
    await vi.waitFor(() => expect(keeper.list()).toMatchObject([{ state: 'connected' }]))
    expect(world.plugin.mostOpen).toBe(1)
  })

  it('comes back in at the next start too when the owner was faster than the disk', async () => {
    const { store, keeper, account } = await world.connected()
    world.plugin.last.input.listener.status({ state: 'blocked' })
    await world.passed(0)
    expect(keeper.list()).toMatchObject([{ state: 'blocked' }])
    await keeper.retry(account)
    await store.change((rows) => rows)
    expect(Object.values(store.rows)[0]).not.toHaveProperty('halted.state')
  })

  // The app said again that Orca must stay out; the slower retry did not know that yet.
  it('stays out when it is blocked again while a second retry is being saved', async () => {
    const { store, keeper, account } = await world.connected()
    world.plugin.last.input.listener.status({ state: 'blocked' })
    await world.passed(0)
    const change = store.change.bind(store)
    const held = Promise.withResolvers<void>()
    vi.spyOn(store, 'change')
      .mockImplementationOnce(change)
      .mockImplementationOnce(async (edit) => {
        await change(edit)
        await held.promise
      })
    world.plugin.onConnect = ({ listener }) => listener.status({ state: 'blocked', text: 'again' })
    const first = keeper.retry(account)
    const second = keeper.retry(account)
    await first
    await vi.waitFor(() =>
      expect(keeper.list()).toMatchObject([{ state: 'blocked', text: 'again' }])
    )
    // The newer halt must be on file before the first retry goes on.
    await store.change((rows) => rows)
    held.resolve()
    await second
    await world.passed(1_000)
    expect(world.plugin.tries).toHaveLength(2)
    expect(keeper.list()).toMatchObject([{ state: 'blocked', text: 'again' }])
  })

  it('opens nothing when Orca quits while it starts', async () => {
    await world.connected()
    const { ChatAppConnectionKeeper } = await import('./chat-app-connection-keeper')
    const { ChatAppAccountStore } = await import('./chat-app-account-store')
    await world.quitOrca()
    const keeper = new ChatAppConnectionKeeper({
      store: new ChatAppAccountStore(join(world.folder, 'accounts.enc')),
      botExists: () => true,
      botBeingDeleted: () => false,
      bot: () => undefined,
      listAccounts: async () => undefined,
      inbox: emptyInbox,
      outbox: emptyOutbox,
      presses: noPresses,
      clearPluginData: () => undefined
    })
    const started = keeper.start()
    keeper.stop()
    await started
    await world.passed(1_000)
    expect(world.plugin.tries).toHaveLength(1)
  })

  it('leaves the accounts of a bot it does not know alone', async () => {
    await world.connected()
    const { keeper } = await world.startOrca(['bot-2'])
    await world.passed(60_000)
    expect(world.plugin.tries).toHaveLength(1)
    expect(keeper.list()).toEqual([])
    expect(existsSync(join(world.folder, 'accounts.enc'))).toBe(true)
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
    const later = () => delayUnlessAborted(random(4) * 200, new AbortController().signal)
    const input = (token: string) => ({ ...APP, botId: 'bot-1', login: { token } })
    let faults = true
    world.plugin = new FakePlugin()
    const { keeper, store, wakeUp } = await world.startOrca()
    // In memory and in fake time: how fast a real disk is would decide what a seed plays.
    let file: Record<string, ChatAppAccount> = {}
    /** Halts that a full disk kept out of the file; Orca still stays out until it quits. */
    const unsavedHalts = new Map<string, ChatAppHalt['state']>()
    vi.spyOn(store['file'], 'read').mockImplementation(async () => file)
    vi.spyOn(store['file'], 'write').mockImplementation(async (next) => {
      await later()
      const isFull = faults && random(5) === 0
      for (const row of Object.values(next).filter((each) => each !== file[each.account])) {
        if (!isFull) {
          unsavedHalts.delete(row.account)
        } else if (row.halted && !row.leaving) {
          unsavedHalts.set(row.account, row.halted.state)
        }
      }
      if (isFull) {
        throw new Error('disk is full')
      }
      file = next
    })
    world.plugin.onConnect = async ({ login, signal }) => {
      await later()
      // Two logins of one account: `a1` and `a2`.
      world.plugin.me = { id: login.token![0]!, name: 'Scout' }
      if (signal?.aborted || (faults && random(4) === 0)) {
        throw new Error('no network')
      }
    }
    world.plugin.onClose = later
    const check = (when: string): void => {
      const open = world.plugin.tries.filter(({ closed }) => !closed)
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
      crash: () => world.plugin.tries.length > 0 && world.plugin.crash(),
      start: () => world.plugin.startAgain(),
      blocked: () => world.plugin.tries.at(-1)?.input.listener.status({ state: 'blocked' }),
      lost: () => world.plugin.tries.at(-1)?.input.listener.status({ state: 'disconnected' }),
      clearing: () => (world.clearFails = !world.clearFails)
    }
    const steps: string[] = []
    const quit = world.quitOrca
    world.quitOrca = async () => {
      const written = quit()
      await world.passed(60_000)
      await written
    }
    const act = async (): Promise<void> => {
      const name = Object.keys(actions)[random(Object.keys(actions).length)]!
      steps.push(name)
      void Promise.resolve(actions[name]!()).catch(() => undefined)
      await world.passed(random(3) * 150)
      check(steps.join(' '))
    }
    for (let count = 0; count < 25; count += 1) {
      await act()
    }
    if (seed % 2 === 0) {
      faults = false
      world.clearFails = false
      world.plugin.startAgain()
      for (let count = 0; count < 40; count += 1) {
        await world.passed(60_000)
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
      const open = world.plugin.tries.filter(({ closed }) => !closed)
      expect(open.map((entry) => entry.input.account).sort(), when).toEqual(
        list
          .filter((entry) => entry.state === 'connected')
          .map((entry) => entry.account)
          .sort()
      )
      for (const { state: shown, account: id } of list) {
        const halted = rows.find((row) => row.account === id)?.halted?.state
        expect(shown, when).toBe(halted ?? unsavedHalts.get(id) ?? 'connected')
      }
    }
    keeper.stop()
    const tries = world.plugin.tries.length
    await world.passed(10_000)
    expect(
      world.plugin.tries.filter(({ closed }) => !closed),
      `seed ${seed} after the end`
    ).toEqual([])
    expect(world.plugin.tries.length - tries, `seed ${seed} opened after the end`).toBe(0)
  }

  // Else one that is turned off keeps the bot from posting by name in every other app.
  it('knows which accounts come back without their owner', async () => {
    const { keeper } = await world.connected()
    const { id } = keeper.accounts()[0]!
    const { plugin } = world
    expect(keeper.staysOn(id)).toBe(true)
    plugin.crash()
    await expect.poll(() => keeper.accounts()[0]?.state).toBe('plugin-stopped')
    expect(keeper.staysOn(id)).toBe(true)
    plugin.isErrored = true
    expect(keeper.staysOn(id)).toBe(false)
    plugin.isErrored = false
    plugin.isOff = true
    expect(keeper.staysOn(id)).toBe(false)
    plugin.isOff = false
    plugin.hasApp = false
    expect(keeper.staysOn(id)).toBe(false)
    plugin.hasApp = true
    plugin.startAgain()
    await expect.poll(() => keeper.accounts()[0]?.state).toBe('connected')
    plugin.last.input.listener.status({ state: 'signed-out' })
    await expect.poll(() => keeper.accounts()[0]?.state).toBe('signed-out')
    expect(keeper.staysOn(id)).toBe(false)
  })

  it('does nothing while the switch is off', async () => {
    await world.connected()
    vi.resetModules()
    vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'off')
    const { installChatAppHost } = await import('./chat-app-host-install')
    const host = installChatAppHost({
      userDataPath: world.folder,
      deps: {
        botExists: () => true,
        botBeingDeleted: () => false,
        listAccounts: async () => undefined,
        ...noConversations
      }
    })
    expect(await host.ensureStarted()).toEqual({ status: 'off' })
  })
})
