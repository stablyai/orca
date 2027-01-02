import { readFileSync } from 'node:fs'
import { setTimeout as realTime } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import type { ChatSignedIn } from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { PluginChatSignInInput } from '../workers/parent-process/plugin-worker-chat-sign-ins'
import { APP, chatAppTestWorld, NOW, SCOUT } from './chat-app-accounts.test-fixture'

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
    input.show({ qr: 'code-1', until: NOW - 1 })
    scans.push(Promise.withResolvers<ChatSignedIn>())
    return scans.at(-1)!.promise
  }
  world.plugin.startAgain()
  const orca = await world.startOrca()
  const { ChatAppSignIns } = await import('./chat-app-sign-ins')
  const signIns = new ChatAppSignIns()
  const begin = (accountId?: string) => {
    const { signIn } = signIns.begin(
      { ...INPUT, accountId },
      { by: '', name: 'Scout' },
      ({ login, owner }, signal) =>
        orca.keeper.connectListed({ ...BOT, login }, accountId, { by: owner, signal }),
      (signal) => void orca.keeper.takeBack(signal)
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

/** One that is connected, and whose window never heard of it. */
async function startUnread() {
  const orca = await start()
  const unread = orca.begin()
  orca.scan('one')
  await world.passed(0)
  orca.signIns.read(unread)
  await expect.poll(() => orca.saved().length).toBe(1)
  const { id } = orca.saved()[0]!
  const signInAgain = async (token: string) => {
    const again = orca.begin(id)
    orca.scan(token)
    await world.passed(0)
    orca.signIns.read(again)
    await expect.poll(() => orca.signIns.read(again)).toMatchObject({ status: 'claimed' })
  }
  const stays = async (token: string) => {
    await realTime(100)
    expect(orca.saved()).toMatchObject([{ id, state: 'connected' }])
    expect(orca.keeper.loginOf('bot-1', id)).toEqual({ token })
  }
  return { ...orca, unread, id, signInAgain, stays }
}

// Else the account goes minutes after its new login, with every reply it still owes.
it.each(['two', 'one'])(
  'leaves an account alone that was signed in again with "%s"',
  async (token) => {
    const { signIns, unread, signInAgain, stays } = await startUnread()
    await world.passed(0)
    await signInAgain(token)
    await world.passed(16 * 60_000)
    signIns.stop(unread)
    await stays(token)
  }
)

it('leaves it alone also when the new login came before the first sign-in had ended', async () => {
  const listing = Promise.withResolvers<void>()
  world.listing = () => {
    world.listing = () => undefined
    return listing.promise
  }
  const { signIns, unread, signInAgain, stays } = await startUnread()
  const again = signInAgain('two')
  await realTime(50)
  listing.resolve()
  await again
  signIns.stop(unread)
  await world.passed(16 * 60_000)
  await stays('two')
})

// Else a login stays connected that nobody took.
it('still removes an unread account when signing in again came to nothing', async () => {
  const { signIns, unread, begin, id, saved, stays } = await startUnread()
  await world.passed(0)
  signIns.stop(begin(id))
  signIns.stop(begin(id))
  await stays('one')
  await world.passed(16 * 60_000)
  signIns.stop(unread)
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

// Else somebody who may no longer change the assistant signs it in, or stays its owner.
it('saves nothing of a sign-in whose right was taken away, at whatever point', async () => {
  world.bot = makeTestBot({ id: 'bot-1' })
  const { keeper, store } = await start()
  const ben = { id: 'ben', name: 'Ben' }
  const connect = (token: string, id?: string, by = MAYA, signal?: AbortSignal) =>
    keeper.connectListed({ ...BOT, login: { token } }, id, { by, signal })
  const first = await connect('first', undefined, ben)
  const id = first.status === 'claimed' ? first.accountId : ''
  const change = store.change.bind(store)
  /** In the write after the new login connected, right before or right after Orca looks. */
  const inWrite = (when: 'before' | 'after') => (end: () => void) =>
    vi.spyOn(store, 'change').mockImplementation((edit) =>
      change((rows) => {
        const isLast = world.plugin.last.input.login.token?.startsWith('taken')
        if (isLast && when === 'before') {
          end()
        }
        const next = edit(rows)
        if (isLast && when === 'after') {
          end()
        }
        return next
      })
    )
  const points: Record<string, (end: () => void) => unknown> = {
    'at the start': (end) => end(),
    'while it connects': (end) => (world.plugin.onConnect = end),
    'in the last look': inWrite('before')
  }
  let tried = 0
  const tryAt = async (point: (end: () => void) => unknown, target?: string) => {
    const over = new AbortController()
    point(() => over.abort())
    const end = await connect(`taken-${(tried += 1)}`, target, MAYA, over.signal)
    vi.restoreAllMocks()
    world.plugin.onConnect = () => undefined
    world.onListed = () => undefined
    expect(over.signal.aborted).toBe(true)
    return end
  }
  const kept = () => structuredClone([store.rows, world.bot])
  const before = kept()
  for (const target of [id, undefined]) {
    world.plugin.me = target ? SCOUT : { id: 'other', name: 'Other' }
    for (const [name, point] of Object.entries(points)) {
      expect(await tryAt(point, target), name).toEqual(GONE)
      await expect.poll(kept, { message: name }).toEqual(before)
      await expect.poll(() => keeper.list().map(({ state }) => state)).toEqual(['connected'])
      expect(world.plugin.tries.find(({ closed }) => !closed)?.input.login).toEqual({
        token: 'first'
      })
    }
  }
  // The other account was never known, so whoever comes next is its owner.
  expect(await connect('next', undefined, ben)).toMatchObject({ status: 'claimed', owner: ben })

  // Taken away once it is being saved is taken away afterwards: all of it stands.
  const late = [inWrite('after'), (end: () => void) => (world.onListed = end)]
  for (const [nth, point] of late.entries()) {
    world.plugin.me = { id: `late-${nth}`, name: 'Late' }
    expect(await tryAt(point)).toMatchObject({ status: 'claimed', owner: MAYA })
    await expect.poll(() => keeper.list().at(-1)?.state).toBe('connected')
    expect(world.bot?.pluginAccounts?.at(-1)?.owner).toEqual(MAYA)
  }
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
