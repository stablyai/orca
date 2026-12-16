import { afterEach, expect, it, vi } from 'vitest'
import { readMobilePolicy, updateMobilePolicy } from './access-events'
import { enterpriseCode } from './identity-browser'
import {
  getEnterpriseIdentity,
  getEnterpriseProof,
  signInEnterprise,
  signOutEnterprise,
  verifyEnterpriseHostProof
} from './identity'

const vault = new Map<string, string>()
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => vault.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    vault.set(key, value)
  },
  deleteItemAsync: async (key: string) => {
    vault.delete(key)
  },
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6
}))
vi.mock('expo-crypto', async (importOriginal) => {
  const { getRandomBytes } = await importOriginal<typeof import('expo-crypto')>()
  return { getRandomBytesAsync: async (length: number) => getRandomBytes(length) }
})
vi.mock('expo-web-browser', () => ({
  openAuthSessionAsync: async (url: string, redirect: string) => ({
    type: 'success',
    url: redirect + '?code=issued&state=' + new URL(url).searchParams.get('state')
  })
}))

afterEach(async () => {
  await signOutEnterprise()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('only redeems a code for the exact mobile callback and pending state', () => {
  const redirect = 'orca://enterprise/auth'
  expect(enterpriseCode(redirect + '?code=issued&state=ok', 'ok')).toBe('issued')
  for (const suffix of [
    '/other?code=issued&state=ok',
    '?code=issued&state=other',
    '?code=issued&state=ok&state=other',
    '?code=issued&state=ok&error=denied',
    '?code=issued&state=ok#token'
  ]) {
    expect(() => enterpriseCode(redirect + suffix, 'ok')).toThrow('enterprise_callback_invalid')
  }
})

it('retains only the selected membership, denies out-of-org hosts and invalidates removed members', async () => {
  const now = 1_775_000_000_000
  vi.useFakeTimers({ toFake: ['Date'], now })
  const session = {
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    expiresAt: now + 120_000,
    cloud: { userId: 'user', email: 'test@example.com', activeOrgId: 'org_other' },
    capabilities: { flags: {} },
    organizations: [
      { orgId: 'org_a', name: 'A' },
      { orgId: 'org_other', name: 'Other' }
    ]
  }
  const active = { ...session, cloud: { ...session.cloud, activeOrgId: 'org_a' } }
  const replies = [
    session,
    { ok: true },
    active,
    { proof: 'short-lived', orgIds: ['org_a'], userId: 'user', expiresAt: session.expiresAt },
    { userId: 'host', orgIds: ['org_other'], expiresAt: session.expiresAt },
    { userId: 'host', orgIds: ['org_a'], expiresAt: session.expiresAt },
    { ...active, organizations: [{ orgId: 'org_other', name: 'Other' }] }
  ]
  vi.stubGlobal('fetch', async () => Response.json(replies.shift() ?? { ok: true }))
  updateMobilePolicy(readMobilePolicy({ allowedOrgIds: ['org_a'] }))
  const identity = await signInEnterprise({ allowedOrgIds: ['org_a'] })
  expect(identity.orgIds).toEqual(['org_a'])
  expect(vault.get('orca.enterprise.identity.v1')).not.toContain('access-token')
  const challenge = 'abcdefghijklmnopqrstuv'
  expect(await getEnterpriseProof(challenge)).toBe('short-lived')
  expect(await verifyEnterpriseHostProof(challenge, 'different-team')).toBe(false)
  expect(await verifyEnterpriseHostProof(challenge, 'same-team')).toBe(true)
  expect(await getEnterpriseIdentity({ forceRefresh: true })).toBeNull()
  expect(await getEnterpriseIdentity()).toBeNull()
  expect(vault.has('orca.enterprise.identity.v1')).toBe(false)
})
