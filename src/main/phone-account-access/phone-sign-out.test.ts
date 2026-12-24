// What the computer asks of Orca Cloud when a phone is removed, or its own sign-in ends.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountPhonesStore } from './account-phones-store'
import { leaveAccount } from './leave-account'
import { reportPhoneOpened, signOutPhone } from './phone-account-access-install'

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ isPackaged: () => true })
}))

let root = ''
let requests: string[]
let bodies: unknown[]
let reply: () => Response
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-phone-sign-out-'))
  requests = []
  bodies = []
  reply = () => Response.json({ ok: true })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const fetchImpl: typeof globalThis.fetch = async (input, init) => {
  const token = new Headers(init?.headers).get('authorization')
  bodies.push(JSON.parse(String(init?.body ?? 'null')))
  requests.push(`${init?.method} ${String(input)} ${token}`)
  return reply()
}
const call: Parameters<typeof signOutPhone>[0] = async (operation) => ({
  status: 'ok',
  value: await operation('mine')
})
const remove = () => signOutPhone(call, 'https://login.example.test', 'rtf/phone', fetchImpl)

it('counts a phone as signed out only when the sign-in service says so', async () => {
  expect(await remove()).toBe(true)
  expect(requests).toEqual([
    'POST https://login.example.test/v1/desktop/auth/sessions/rtf%2Fphone/revoke Bearer mine'
  ])
  reply = () => Response.json({ error: 'session_not_found' }, { status: 404 })
  expect(await remove()).toBe(true)
  for (const [status, error] of [
    [404, 'not_found'],
    [403, 'revoke_not_allowed'],
    [503, 'unavailable']
  ] as const) {
    reply = () => Response.json({ error }, { status })
    expect(await remove()).toBe(false)
  }
  reply = () => {
    throw new TypeError('fetch failed')
  }
  expect(await remove()).toBe(false)
})

it('reports an opened phone until the sign-in service says its email is done', async () => {
  const report = () =>
    reportPhoneOpened(
      call,
      'https://login.example.test',
      { sessionId: 'rtf_phone', computerName: 'Studio Mac' },
      fetchImpl
    )
  reply = () => Response.json({ done: false })
  expect(await report()).toBe(false)
  reply = () => Response.json({ done: true })
  expect(await report()).toBe(true)
  reply = () => Response.json({ error: 'not_found' }, { status: 404 })
  expect(await report()).toBe(false)
  expect(requests[0]).toBe(
    'POST https://login.example.test/v1/desktop/auth/phone-opened Bearer mine'
  )
  expect(bodies[0]).toEqual({
    sessionId: 'rtf_phone',
    computerName: 'Studio Mac',
    timeZone: expect.stringMatching(/./)
  })
})

it('leaves an account with the ending sign-in: off the list, its waiting phones signed out, no other’s', async () => {
  const phones = new AccountPhonesStore(root)
  await phones.remove({ accountId: 'ada', sessionId: 'rtf_waiting' })
  await phones.remove({ accountId: 'ada', sessionId: 'rtf_done' })
  await phones.signedOut('rtf_done')
  await phones.remove({ accountId: 'bob', sessionId: 'rtf_bob' })
  const leave = (flags: Record<string, boolean>) =>
    leaveAccount(
      root,
      { apiBaseUrl: 'https://login.example.test' },
      { userId: 'ada' },
      {
        accessToken: 'mine',
        refreshToken: 'refresh',
        expiresAt: 1,
        capabilities: { flags, refreshedAt: 1 }
      },
      fetchImpl
    )
  await leave({})
  expect(requests).toEqual([])
  reply = () => {
    throw new TypeError('fetch failed')
  }
  await leave({ 'mobile.signInWithPass': true })
  expect(requests.toSorted()).toEqual([
    'DELETE https://connector.orca.dev/v1/computers/this Bearer mine',
    'POST https://login.example.test/v1/desktop/auth/sessions/rtf_waiting/revoke Bearer mine'
  ])
})
