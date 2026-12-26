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

it('expires an unmatched poll finishing after the deadline', async () => {
  const r = rig()
  const { poll } = await r.begin()
  const result = poll()
  r.expire()
  expect(await result).toEqual({ step: 'expired' })
})
