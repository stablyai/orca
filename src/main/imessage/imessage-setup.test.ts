import { expect, it, vi } from 'vitest'
import { verifiedAccounts } from './imessage-permissions'
import { probeMessages } from './imessage-probe'
import { createIMessageSetup } from './imessage-setup'
import type { Setup } from './imessage-transport'
import { fixture, start } from './self-chat.test-fixture'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))

const login = 'self@example.test'
const owner = 'owner@example.test'
const botId = 'scout'
const accounts = verifiedAccounts([['account', 'E:self@example.test']])
it('requires an unambiguous email on each active account', () => {
  expect(verifiedAccounts([['uuid', 'iMessage']])).toEqual([])
  expect(verifiedAccounts([[login, owner]])).toEqual([])
  expect(
    verifiedAccounts([
      ['a', login],
      ['b', login]
    ])
  ).toEqual([])
  expect(
    verifiedAccounts([
      ['a', login],
      ['b', owner]
    ])
  ).toEqual([
    { id: 'a', address: login },
    { id: 'b', address: owner }
  ])
})

function rig() {
  const { reader, add, writer } = fixture()
  writer.exec(
    "UPDATE chat SET chat_identifier='owner@example.test',guid='dedicated'; UPDATE handle SET id='owner@example.test' WHERE ROWID=1"
  )
  let time = start
  let closed = false
  let active = accounts
  const bindings: Setup[] = []
  const setup = createIMessageSetup({
    now: () => time,
    probe: async (command) => probeMessages(reader.path, command, time),
    accounts: async () =>
      closed ? { automation: 'closed', accounts: [] } : { automation: 'allowed', accounts: active },
    open: async (target) => bindings.push(target)
  })
  return {
    add,
    writer,
    bindings,
    setup,
    expire() {
      time += 300001
    },
    setClosed(value: boolean) {
      closed = value
    },
    signOut() {
      active = []
    },
    async begin(input = owner) {
      const result = await setup({ action: 'connect', owner: input, botId, login })
      if (result.step !== 'claim') {
        throw new Error('no claim')
      }
      return {
        code: result.code,
        cancel: () => setup({ action: 'cancel', botId, token: result.token }),
        poll: () => setup({ action: 'poll', botId, token: result.token })
      }
    }
  }
}

it('only admits the exact one-use code from the specified inbound owner', async () => {
  const r = rig()
  const { code, poll } = await r.begin()
  r.add(code, 1)
  const stranger = r.add(code, 0)
  r.writer.prepare('UPDATE message SET handle_id=2 WHERE ROWID=?').run(stranger)
  r.add(`quoted ${code}`, 0)
  expect(await poll()).toEqual({ step: 'waiting' })
  expect(r.bindings).toEqual([])
  r.add(code, 0)
  expect(await poll()).toEqual({ step: 'connected' })
  expect(await poll()).toEqual({ step: 'expired' })
  expect(r.bindings).toEqual([
    { chatGuid: 'dedicated', botId, address: owner, accountId: 'account', dedicatedAccount: login }
  ])
})

it.each(['expiry', 'attempts', 'sign-out'])(
  'rejects a correct owner code after %s',
  async (reason) => {
    const r = rig()
    const { code, poll } = await r.begin()
    if (reason === 'attempts') {
      for (let n = 0; n < 5; n++) {
        r.add('wrong', 0)
      }
    }
    if (reason === 'expiry') {
      r.expire()
    }
    if (reason === 'sign-out') {
      r.signOut()
    }
    r.add(code, 0)
    expect(await poll()).toEqual({ step: 'expired' })
    expect(r.bindings).toEqual([])
  }
)

it('keeps a correct code while Messages is closed and verifies the account when reopened', async () => {
  const r = rig()
  const { code, poll } = await r.begin()
  r.add(code, 0)
  r.setClosed(true)
  expect(await poll()).toMatchObject({ step: 'claim', code, closed: true })
  expect(r.bindings).toEqual([])
  r.setClosed(false)
  expect(await poll()).toEqual({ step: 'connected' })
})

it('cancels a claim even while the matching probe is in flight', async () => {
  const r = rig()
  const { code, poll, cancel } = await r.begin()
  r.add(code, 0)
  const pending = poll()
  await cancel()
  expect(await pending).toEqual({ step: 'expired' })
  expect(r.bindings).toEqual([])
})

it('issues a code only after the owner supplies a complete international number', async () => {
  const { setup } = rig()
  const connect = (input: string) => setup({ action: 'connect', botId, login, owner: input })
  for (const input of ['415-555-0123', '+12345', '+01234567890', '+4412345678901234']) {
    await expect(connect(input)).rejects.toThrow('IMESSAGE_OWNER')
  }
  expect(await connect('+1 415-555-0123')).toMatchObject({ step: 'claim' })
})

it.each([
  ['Contacts formatting', '\u200e+44\u00a020\u202f7946\u2060\u20110958\u200f'],
  ['direction marks', '\u202a+44\u202b20\u202c7946\u202d0958\u202e'],
  ['an optional trunk prefix', '+44 (0)20 7946 0958']
])('verifies a pasted owner number with %s against its international handle', async (_, input) => {
  const r = rig()
  r.writer.exec(
    "UPDATE chat SET chat_identifier='+442079460958'; UPDATE handle SET id='tel:+442079460958' WHERE ROWID=1"
  )
  const { code, poll } = await r.begin(input)
  r.add(code, 0)
  expect(await poll()).toEqual({ step: 'connected' })
  expect(r.bindings[0].address).toBe('+442079460958')
})

it('invalidates the owner code on disconnect', async () => {
  const r = rig()
  const { code, poll } = await r.begin()
  await r.setup({ action: 'disconnect', botId })
  r.add(code, 0)
  expect(await poll()).toEqual({ step: 'expired' })
  expect(r.bindings).toEqual([])
})

it('expires an owner claim when the database rolls back', async () => {
  const r = rig()
  const { poll } = await r.begin()
  r.writer.exec('DELETE FROM message')
  expect(await poll()).toEqual({ step: 'expired' })
})

it('expires an unmatched poll finishing after the deadline', async () => {
  const r = rig()
  const { poll } = await r.begin()
  const result = poll()
  r.expire()
  expect(await result).toEqual({ step: 'expired' })
})
