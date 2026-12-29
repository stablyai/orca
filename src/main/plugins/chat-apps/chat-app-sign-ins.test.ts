import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { ChatSignedIn } from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import type { PluginChatSignInInput } from '../workers/parent-process/plugin-worker-chat-sign-ins'
import { APP, chatAppTestWorld } from './chat-app-accounts.test-fixture'

const world = chatAppTestWorld()
const INPUT = { ...APP, botId: 'bot-1', login: { server: 'chat.example.com' } }
const MAYA = { id: 'maya', name: 'Maya' }

/** A plugin that shows a code and then waits until it is scanned. */
async function start() {
  const scanned = Promise.withResolvers<ChatSignedIn>()
  let input: PluginChatSignInInput | undefined
  world.plugin.onSignIn = (given) => {
    input = given
    given.show({ qr: 'code-1', until: Date.now() - 1 })
    return scanned.promise
  }
  world.plugin.startAgain()
  const orca = await world.startOrca()
  const { ChatAppSignIns } = await import('./chat-app-sign-ins')
  const signIns = new ChatAppSignIns()
  return { ...orca, signIns, scanned, given: () => input! }
}

it('gives a login only to the window that waits for it, and only once', async () => {
  const { signIns, scanned, given } = await start()
  const first = signIns.begin(INPUT, 'Scout')!.signIn
  expect(signIns.read('bot-1', first)).toMatchObject({ step: { qr: 'code-1', leftMs: 0 } })
  const asked = given().ask([{ key: 'digits', title: 'Digits' }])
  const now = signIns.read('bot-1', first)
  const ask = now.status === 'signing-in' && now.ask ? now.ask.id : ''
  signIns.read('bot-1', first, { ask: 'an older question', typed: { digits: '1' } })
  signIns.read('bot-1', first, { ask, typed: { digits: '22', other: 'x' } })
  expect(await asked).toEqual({ digits: '22' })

  // The window was opened anew, so the first scan is for nobody.
  const before = given()
  const second = signIns.begin(INPUT, 'Scout')!.signIn
  expect(before.signal.aborted).toBe(true)
  scanned.resolve({ login: { token: 'scanned' }, owner: MAYA })
  await world.passed(0)
  const gone = { status: 'refused', reason: 'gone' }
  expect(signIns.read('bot-1', first)).toEqual(gone)
  expect(signIns.read('bot-2', second)).toEqual(gone)
  expect(signIns.read('bot-1', second)).toMatchObject({
    status: 'signed-in',
    input: { ...INPUT, login: { token: 'scanned' } },
    owner: MAYA
  })
  expect(signIns.read('bot-1', second)).toEqual(gone)
})

// Else whoever scans a code later could take the assistant over.
it('makes who signed in the owner of a new account, and never of one that has an owner', async () => {
  const { keeper, store } = await start()
  const login = { token: 'scanned' }
  const claim = await keeper.connectListed({ ...INPUT, login }, undefined, MAYA)
  expect(claim).toMatchObject({ status: 'claimed', owner: MAYA })
  const accountId = claim.status === 'claimed' ? claim.accountId : ''
  const again = { ...INPUT, login: { token: 'second' } }
  expect(await keeper.connectListed(again, accountId, { id: 'ben' })).toMatchObject({
    status: 'claimed',
    owner: MAYA
  })
  expect(keeper.loginOf('bot-1', accountId)).toEqual({ token: 'second' })
  expect(keeper.loginOf('bot-2', accountId)).toBeUndefined()
  await store.change((rows) => rows)
  expect(readFileSync(`${world.folder}/accounts.enc`, 'utf8')).not.toContain('second')
})
