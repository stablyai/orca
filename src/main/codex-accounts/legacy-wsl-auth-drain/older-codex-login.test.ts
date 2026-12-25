import { expect, it } from 'vitest'
import { leavesOlderCodexLogin } from './older-codex-login'

const login = (accountId: string, expiresAt?: number, token = 'fake'): string =>
  JSON.stringify({
    tokens: {
      account_id: accountId,
      access_token: 'fake',
      refresh_token: token,
      id_token: 'fake',
      expires_at: expiresAt
    }
  })
const home = (linuxPath: string, contents: string) => ({
  linuxPath,
  read: { kind: 'present' as const, contents }
})

it('finds an older or incomparable copy of the old login in any home the drain does not update', () => {
  const leaves = (contents: string, updatedHome?: string): boolean =>
    leavesOlderCodexLogin(login('a', 200), updatedHome, [
      home('/system', contents),
      home('/other', login('b', 100))
    ])
  expect(leaves(login('a', 100))).toBe(true)
  expect(leaves(login('a', 100), '/other')).toBe(true)
  expect(leaves(login('a', 300), '/other')).toBe(true)
  expect(leaves(login('a'), '/system')).toBe(true)
  expect(leaves(login('a', 100), '/system')).toBe(false)
  expect(leaves(login('a', 200), '/system')).toBe(false)
  expect(leaves(login('a', 200, 'other'), '/system')).toBe(true)
  expect(leaves(login('a', 300))).toBe(false)
  const apiKey = JSON.stringify({ OPENAI_API_KEY: 'fake' })
  expect(leaves(apiKey)).toBe(false)
  expect(leaves('{ damaged')).toBe(true)
  expect(leaves(JSON.stringify({ tokens: { account_id: 'a', access_token: 'half' } }))).toBe(true)
  expect(leavesOlderCodexLogin(apiKey, undefined, [home('/system', login('a', 100))])).toBe(false)
})

it('reads the age past an empty expiry', () => {
  const claims = Buffer.from(JSON.stringify({ exp: 200 })).toString('base64url')
  const old = JSON.stringify({
    tokens: {
      account_id: 'a',
      access_token: 'x',
      refresh_token: 'x',
      id_token: `x.${claims}.x`,
      expires_at: ''
    }
  })
  expect(leavesOlderCodexLogin(old, undefined, [home('/system', login('a', 100))])).toBe(true)
  expect(leavesOlderCodexLogin(old, undefined, [home('/system', login('a', 300))])).toBe(false)
})
