import { readFileSync } from 'node:fs'
import { setTimeout as realTime } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import type { ChatSignedIn } from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { PluginChatSignInInput } from '../workers/parent-process/plugin-worker-chat-sign-ins'
import { APP, chatAppTestWorld, SCOUT } from './chat-app-accounts.test-fixture'

const world = chatAppTestWorld()
const BOT = { ...APP, botId: 'bot-1' }
const INPUT = { ...BOT, login: { server: 'chat.example.com' } }
const MAYA = { id: 'maya', name: 'Maya' }
const GONE = { status: 'refused', reason: 'gone' }

/** A plugin that shows a code and then waits until it is scanned. */
async function start() {
  const given: PluginChatSignInInput[] = []
  const scans: PromiseWithResolvers<ChatSignedIn>[] = []
  world.plugin.onSignIn = (input) => {
    given.push(input)
    input.show({ qr: 'code-1', until: Date.now() - 1 })
    scans.push(Promise.withResolvers<ChatSignedIn>())
    return scans.at(-1)!.promise
  }
  world.plugin.startAgain()
  const orca = await world.startOrca()
  const { ChatAppSignIns } = await import('./chat-app-sign-ins')
  const signIns = new ChatAppSignIns()
  const begin = () => {
    const { signIn } = signIns.begin(
      INPUT,
      { by: '', name: 'Scout' },
      ({ login, owner }, signal) =>
        orca.keeper.connectListed({ ...BOT, login }, undefined, { by: owner, signal }),
      (accountId) => void orca.keeper.disconnectListed('bot-1', accountId)
    )!
    return { botId: 'bot-1', by: '', signIn }
  }
  const scan = (token: string) => scans.at(-1)!.resolve({ login: { token }, owner: MAYA })
  return { ...orca, signIns, begin, scan, given, saved: () => orca.keeper.accounts() }
}

it('connects the account for the window that waits for it, and for nobody else', async () => {
  const { signIns, begin, scan, given, saved } = await start()
  const first = begin()
  expect(signIns.read(first)).toMatchObject({ step: { qr: 'code-1', leftMs: 0 } })
  const older = given[0]!.ask([{ key: 'digits', title: 'Digits' }])
  const asked = given[0]!.ask([{ key: 'digits', title: 'Digits' }])
  await expect(older).rejects.toThrow('another question')
  const now = signIns.read(first)
  const ask = now.status === 'signing-in' && now.ask ? now.ask.id : ''
  signIns.read(first, { ask: 'an older question', typed: { digits: '1' } })
  signIns.read({ ...first, by: 'ben' }, { ask, typed: { digits: '2' } })
  signIns.read(first, { ask, typed: { digits: '22', other: 'x' } })
  expect(await asked).toEqual({ digits: '22' })

  // The window was opened anew, so the first scan is for nobody.
  const late = given[0]!.ask([])
  const second = begin()
  await expect(late).rejects.toThrow('over')
  expect(given[0]!.signal.aborted).toBe(true)
  scan('scanned')
  await expect.poll(() => signIns.read(second)).toMatchObject({ status: 'claimed', owner: MAYA })
  expect(signIns.read(first)).toEqual(GONE)
  expect(signIns.read({ ...second, by: 'ben' })).toEqual(GONE)
  // An answer that got lost can be read again, and holds no login.
  expect(JSON.stringify(signIns.read(second))).not.toContain('scanned')
  signIns.stop(second)
  await world.passed(0)
  expect(saved()).toHaveLength(1)
})

// Else an account stays connected that somebody cancelled.
it('leaves no account behind when the window closes, however late', async () => {
  const { signIns, begin, scan, saved } = await start()
  const connecting = Promise.withResolvers<void>()
  world.plugin.onConnect = () => connecting.promise
  const first = begin()
  scan('one')
  // Nobody has asked since: the window may be gone without a word.
  await realTime(300)
  expect(world.plugin.tries).toHaveLength(0)
  signIns.read(first)
  await expect.poll(() => world.plugin.tries.length).toBe(1)
  signIns.stop(first)
  connecting.resolve()
  await world.passed(0)
  await expect.poll(() => world.plugin.last.closed).toBe(true)
  expect(saved()).toEqual([])

  // Already connected, but the window never heard of it.
  const second = begin()
  scan('two')
  await world.passed(0)
  signIns.read(second)
  await expect.poll(() => saved().length).toBe(1)
  await world.passed(0)
  signIns.stop(second)
  await expect.poll(saved).toEqual([])

  // The same without a stop.
  const third = begin()
  scan('three')
  await world.passed(0)
  signIns.read(third)
  await expect.poll(() => saved().length).toBe(1)
  await world.passed(16 * 60_000)
  await expect.poll(saved).toEqual([])
})

// Else whoever scans a code later could take the assistant over.
it('makes who signed in the owner of an account that has none, and of no other', async () => {
  const { keeper, store } = await start()
  const connect = (token: string, id?: string, by = MAYA) =>
    keeper.connectListed({ ...BOT, login: { token } }, id, { by })
  const claim = await connect('first')
  expect(claim).toMatchObject({ status: 'claimed', owner: MAYA })
  const id = claim.status === 'claimed' ? claim.accountId : ''
  const ben = { id: 'ben', name: 'Ben' }
  expect(await connect('second', id, ben)).toMatchObject({ status: 'claimed', owner: MAYA })
  expect(keeper.loginOf('bot-1', id)).toEqual({ token: 'second' })
  // Cancelled while it connects: the old login stays.
  const input = { ...BOT, login: { token: 'cancelled' } }
  expect(await keeper.connectListed(input, id, { signal: AbortSignal.abort() })).toEqual(GONE)
  expect(keeper.loginOf('bot-1', id)).toEqual({ token: 'second' })
  // Cancelled at the last moment, while the new one is written: the old one goes on.
  const change = store.change.bind(store)
  const cancelledIn = (nth: number) => {
    const over = new AbortController()
    let calls = 0
    const spy = vi.spyOn(store, 'change').mockImplementation(async (edit) => {
      await change(edit)
      calls += 1
      if (calls === nth) {
        over.abort()
        spy.mockRestore()
      }
    })
    return over.signal
  }
  expect(await keeper.connectListed(input, id, { signal: cancelledIn(1) })).toEqual(GONE)
  expect(keeper.loginOf('bot-1', id)).toEqual({ token: 'second' })
  await expect.poll(() => world.plugin.tries.at(-1)?.input.login).toEqual({ token: 'second' })
  await expect.poll(() => keeper.list().map(({ state }) => state)).toEqual(['connected'])
  // Of a new account nothing stays.
  world.plugin.me = { id: 'other', name: 'Other' }
  expect(await keeper.connectListed(input, undefined, { signal: cancelledIn(2) })).toEqual(GONE)
  await expect.poll(() => Object.keys(store.rows)).toHaveLength(1)
  world.plugin.me = SCOUT
  // The login of an account is for its own plugin and its own bot.
  expect(keeper.isListed({ ...BOT, pluginKey: 'acme.other' }, id)).toBe(false)
  expect(keeper.isListed({ ...BOT, app: 'other' }, id)).toBe(false)
  expect(keeper.isListed({ ...BOT, botId: 'bot-2' }, id)).toBe(false)
  await store.change((rows) => rows)
  expect(readFileSync(`${world.folder}/accounts.enc`, 'utf8')).not.toContain('second')

  // The login is lost, but the bot's record still knows whose it is.
  const account = { id, pluginKey: APP.pluginKey, appName: 'My App', owner: MAYA }
  world.bot = makeTestBot({ id: 'bot-1', pluginAccounts: [account] })
  await store.change(() => ({}))
  await expect.poll(() => keeper.accounts()).toEqual([])
  expect(await connect('third', id, ben)).toMatchObject({ status: 'claimed', owner: MAYA })
  await store.change(() => ({}))
  await expect.poll(() => keeper.accounts()).toEqual([])
  // Added as if it were new, it is still hers.
  expect(await connect('fourth', undefined, ben)).toMatchObject({ status: 'claimed', owner: MAYA })
})

// Its own messages count for nothing, so nobody could ask any more.
it('takes no bot for the owner', async () => {
  const { keeper } = await start()
  const connect = (by: ChatSignedIn['owner']) =>
    keeper.connectListed({ ...BOT, login: { token: `${by?.id}` } }, undefined, { by })
  expect(await connect({ id: world.plugin.me.id })).toMatchObject({ status: 'pending' })
  world.plugin.me = { id: 'second', name: 'Second' }
  expect(await connect({ ...MAYA, bot: true })).toMatchObject({ status: 'pending' })
})
