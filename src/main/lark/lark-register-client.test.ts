import { expect, it } from 'vitest'
import { beginLarkRegistration, pollLarkRegistration } from './lark-register-client'

const answers = (bodies: object[]) => {
  const asked: string[] = []
  const fetchImpl: typeof fetch = async (url, init) => {
    asked.push(
      `${new URL(String(url)).host} ${new URLSearchParams(String(init?.body)).get('action')}`
    )
    return Response.json(bodies.shift() ?? {})
  }
  return { asked, fetchImpl }
}
const BEGUN = {
  device_code: 'device-1',
  user_code: 'ABCD-1234',
  verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=ABCD-1234'
}

// Lark's page calls a code from Lark's own server expired, so nobody on Lark could connect.
it.each([
  ['lark', 'open.larksuite.com'],
  ['feishu', 'open.feishu.cn']
] as const)('takes every code from Feishu, and opens the page of %s', async (region, page) => {
  const { asked, fetchImpl } = answers([{}, BEGUN])
  const session = await beginLarkRegistration({ region, botName: 'Scout' }, { fetchImpl })
  expect(asked).toEqual(['accounts.feishu.cn init', 'accounts.feishu.cn begin'])
  const url = new URL(session.verificationUriComplete)
  expect(url.host).toBe(page)
  expect(url.searchParams.get('user_code')).toBe('ABCD-1234')
})

it('asks Lark for the login once Feishu says that the person is there', async () => {
  const login = { client_id: 'cli_1', client_secret: 'secret' }
  const { asked, fetchImpl } = answers([
    {},
    BEGUN,
    { error: 'authorization_pending' },
    { user_info: { tenant_brand: 'lark' } },
    { ...login, user_info: { open_id: 'ou_1', tenant_brand: 'lark' } }
  ])
  const session = await beginLarkRegistration({ region: 'lark', botName: 'Scout' }, { fetchImpl })
  expect(await pollLarkRegistration(session, { fetchImpl })).toMatchObject({ status: 'pending' })
  const switched = await pollLarkRegistration(session, { fetchImpl })
  expect(switched).toMatchObject({ status: 'domain_switched', region: 'lark' })
  const onLark = { ...session, pollRegion: 'lark' as const }
  expect(await pollLarkRegistration(onLark, { fetchImpl })).toMatchObject({
    status: 'completed',
    clientId: 'cli_1',
    region: 'lark',
    ownerOpenId: 'ou_1'
  })
  expect(asked.slice(2)).toEqual([
    'accounts.feishu.cn poll',
    'accounts.feishu.cn poll',
    'accounts.larksuite.com poll'
  ])
})
