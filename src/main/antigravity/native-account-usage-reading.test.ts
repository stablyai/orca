import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'
import {
  readAntigravityUsageSnapshot,
  recordAntigravityUsageReading,
  sanitizeStoredAntigravityUsage,
  seedAntigravityCachedUsage
} from './native-account-usage-reading'
import { recordInactiveAntigravityUsageReadings } from './native-account-inactive-usage'
import { storedAntigravityReading } from './native-account-usage-schema'

const target = { runtime: 'host' as const, wslDistro: null }
const signedOut: ProviderRateLimits = {
  provider: 'antigravity',
  session: null,
  weekly: null,
  updatedAt: 4_000_000_000_000,
  status: 'error',
  error: 'Sign in again',
  usageMetadata: { failureKind: 'missing-credentials' }
}

it('marks only the credential a usage read found signed out, never a newer saved sign-in', async () => {
  const h = harness(credential('a', 1))
  const id = (await h.service.addCurrentAccount()).activeAccountId!
  const startRead = () =>
    h.service.runPromptFreeUsageOp((deps) => readAntigravityUsageSnapshot(deps, target), 'parallel')
  const finish = (login: NonNullable<Awaited<ReturnType<typeof startRead>>>['login']) =>
    h.service.runPromptFreeUsageOp(
      (deps) => recordAntigravityUsageReading(deps, target, login!, signedOut),
      'parallel'
    )
  const signedOutAt = () => h.getVault().accounts.find((a) => a.id === id)?.signedOutAt

  // The user signs in again while the read that will find the old login signed out is running.
  const stale = (await startRead())!.login
  h.setNative(credential('a', 2))
  await h.service.addCurrentAccount()
  await finish(stale)
  expect(signedOutAt()).toBeUndefined()

  await finish((await startRead())!.login)
  expect(signedOutAt()).toBe(signedOut.updatedAt)
})

it('keeps attributing quota across agy refreshing its keychain login in place, never across switches or launches', async () => {
  const h = harness(credential('a', 1), {
    keychain: true,
    cdat: '20261208133047Z',
    accountSwitchingEnabled: () => true
  })
  const a = (await h.service.addCurrentAccount()).activeAccountId!
  h.setNative(credential('b', 2))
  const b = (await h.service.addCurrentAccount()).activeAccountId!
  await h.service.selectAccount(a)
  const startRead = async () =>
    (await h.service.runPromptFreeUsageOp(
      (deps, persist) => readAntigravityUsageSnapshot(deps, target, persist),
      'parallel'
    ))!.login!
  const finish = async (login: Awaited<ReturnType<typeof startRead>>, usedPercent: number) =>
    (await h.service.runPromptFreeUsageOp(
      (deps) =>
        recordAntigravityUsageReading(deps, target, login, {
          ...signedOut,
          session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
          status: 'ok',
          error: null,
          usageMetadata: {}
        }),
      'parallel'
    ))!
  expect((await h.service.listAccounts()).activeAccountId).toBe(a)
  const readsBeforeRefresh = vi.mocked(h.backend.read).mock.calls.length

  // agy refreshes in place BEFORE a read (same cdat, new fingerprint): prompt-free attribution
  // survives (#60744), stale expiresAt/oauthGrant are dropped, and launches still verify the secret.
  h.setNative(credential('a', 3))
  const listed = await h.service.listAccounts()
  expect(listed.activeAccountId).toBe(a)
  expect(listed.currentAccount).toMatchObject({ subject: 'a', identityKnown: true })
  expect(listed.currentAccount?.expiresIn).toBeUndefined()
  expect(listed.currentAccount?.expiredAt).toBeUndefined()
  const before = await startRead()
  expect(before.oauthGrant).toBeUndefined()
  expect((await finish(before, 40)).account?.id).toBe(a)
  expect(
    h.getVault().accounts.find((x) => x.id === a)?.usage?.[0]?.rateLimits.session?.usedPercent
  ).toBe(40)
  expect(h.backend.read).toHaveBeenCalledTimes(readsBeforeRefresh)

  // A fingerprint change IN THE MIDDLE of a read (even under the same cdat) drops the reading
  // instead of filing it under the old account; a steady retry after it succeeds.
  const midRefresh = await startRead()
  h.setNative(credential('a', 4))
  expect(await finish(midRefresh, 95)).toMatchObject({ switched: true, account: null })
  expect(
    h.getVault().accounts.find((x) => x.id === a)?.usage?.[0]?.rateLimits.session?.usedPercent
  ).toBe(40)
  const retry = await startRead()
  expect((await finish(retry, 45)).account?.id).toBe(a)
  expect(
    h.getVault().accounts.find((x) => x.id === a)?.usage?.[0]?.rateLimits.session?.usedPercent
  ).toBe(45)
  expect(h.backend.read).toHaveBeenCalledTimes(readsBeforeRefresh)

  // Launches never carry over across a refreshed fingerprint.
  await h.service.prepareForLaunch({ mayPrompt: false })
  expect(h.backend.read).toHaveBeenCalledTimes(readsBeforeRefresh + 1)

  // A usage read spanning Orca switches reports switched=true and never writes stale quota.
  const spanning = await startRead()
  await h.service.selectAccount(b)
  await h.service.selectAccount(a)
  h.setNative(credential('a', 5))
  expect(await finish(spanning, 90)).toMatchObject({ switched: true, account: null })
  expect(
    h.getVault().accounts.find((x) => x.id === a)?.usage?.[0]?.rateLimits.session?.usedPercent
  ).toBe(45)

  // If a switch publishes B to Keychain but readback fails, verifiedLogin was already cleared on disk
  // before the write so B is never misattributed back to A via unchanged cdat.
  const origRead = h.backend.read
  let sawWrite = false
  const origWrite = h.backend.write
  h.backend.write = vi.fn(async (contents, expected, beforeWrite) => {
    sawWrite = true
    expect(h.getVault().verifiedLogin).toBeUndefined()
    return origWrite(contents, expected, beforeWrite)
  })
  h.backend.read = vi.fn(async () => {
    if (sawWrite) {
      throw new Error('readback failed')
    }
    return origRead()
  })
  await expect(h.service.selectAccount(b)).rejects.toThrow('readback failed')
  h.backend.write = origWrite
  h.backend.read = origRead
  expect(h.getVault().verifiedLogin).toBeUndefined()
  expect((await h.service.listAccounts()).activeAccountId).toBeNull()

  // External switch under same cdat + explicit read updates verifiedLogin on disk so a later
  // refresh never resurrects an older account; a recreated item (new cdat) drops attribution.
  await h.service.readCurrentAccount()
  h.setNative(credential('b', 6))
  expect((await h.service.listAccounts()).activeAccountId).toBe(b)
  const beforeNewItem = await startRead()
  h.setNative(credential('a', 7), '20261208150000Z')
  expect(await finish(beforeNewItem, 100)).toMatchObject({ switched: true, account: null })
  expect((await h.service.listAccounts()).activeAccountId).toBeNull()
  // A steady read against an unverified Keychain item with saved accounts settles unconfirmed.
  const unreadBefore = await startRead()
  expect(await finish(unreadBefore, 100)).toMatchObject({
    switched: true,
    unconfirmed: true,
    account: null
  })
  // Keychain -> file store transition mid-fetch also drops instead of falling through.
  await h.service.readCurrentAccount()
  const beforeKindFlip = await startRead()
  const fileCred = (await h.backend.read())!
  const origQuiet = h.backend.readWithoutPrompt!
  h.backend.readWithoutPrompt = vi.fn(async () => ({ credential: fileCred }))
  expect(await finish(beforeKindFlip, 88)).toMatchObject({ switched: true, account: null })
  h.backend.readWithoutPrompt = origQuiet
})

it('uses id_token_email in usage snapshots only when identity is absent and preserves saved verified emails', async () => {
  const subjectOnly = (sub: string, email: string) =>
    JSON.stringify({
      auth_method: 'consumer',
      id_token: `e30.${Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', sub, email, email_verified: false })).toString('base64url')}.synthetic`,
      id_token_email: email,
      token: {
        access_token: `synthetic-${sub}`,
        refresh_token: `refresh-${sub}`,
        expiry: '2030-01-01T00:00:00Z'
      }
    })

  const h = harness(refreshedWithoutIdToken(1, 'refresh-headless'))
  const snap = (s = h) =>
    s.service.runPromptFreeUsageOp((deps) => readAntigravityUsageSnapshot(deps, target), 'parallel')

  expect((await snap())?.login).toMatchObject({
    kind: 'credential',
    accountId: null,
    email: 'a@example.invalid'
  })
  const keptId = (await h.service.addCurrentAccount({ keepUnidentified: true })).activeAccountId!
  expect(h.getVault().accounts[0]?.email).toBe('a@example.invalid')
  expect(await snap()).toMatchObject({
    login: { kind: 'credential', accountId: keptId, email: 'a@example.invalid' },
    accounts: [{ accountId: keptId, email: 'a@example.invalid' }]
  })

  const h2 = harness(credential('a', 1))
  const savedId = (await h2.service.addCurrentAccount()).activeAccountId!
  h2.setNative(subjectOnly('a', 'spoofed@example.invalid'))
  expect((await snap(h2))?.login).toMatchObject({ accountId: savedId, email: 'a@example.invalid' })
  expect((await h2.service.listAccounts()).currentAccount?.email).toBe('a@example.invalid')

  h2.setNative(subjectOnly('b', 'unverified@example.invalid'))
  expect((await snap(h2))?.login).toMatchObject({ accountId: null, email: null })
  expect((await h2.service.listAccounts()).currentAccount?.email).toBeNull()

  // Recording usage must not restore an earlier unverified email once a subject-only JWT appears.
  const h3 = harness(refreshedWithoutIdToken(1, 'refresh-b'))
  const before = (await snap(h3))!.login!
  expect(before.email).toBe('a@example.invalid')
  h3.setNative(subjectOnly('b', 'a@example.invalid'))
  const recorded = await h3.service.runPromptFreeUsageOp((deps) =>
    recordAntigravityUsageReading(deps, target, before, signedOut)
  )
  expect(recorded?.account).toEqual({ id: null, email: null })
})

it('preserves reading source and ignores untrusted pre-fix or inactive host readings on macOS (#68348)', async () => {
  const h = harness(credential('a', 1))
  const accountId = (await h.service.addCurrentAccount()).activeAccountId!
  const okAt = (usedPercent: number, updatedAt: number): ProviderRateLimits => ({
    provider: 'antigravity',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: {}
  })

  // Inactive recordings stamp source='inactive' and stay hidden on darwin host while remaining valid on linux.
  const storedCred = h.getVault().accounts[0]!.credentials
  await h.service.runPromptFreeUsageOp((deps) =>
    recordInactiveAntigravityUsageReadings(deps, target, [
      { accountId, originalCredentials: storedCred, limits: okAt(77, 200) }
    ])
  )
  const inactiveEntry = sanitizeStoredAntigravityUsage(h.getVault().accounts[0]?.usage)
  expect(inactiveEntry?.[0]?.source).toBe('inactive')
  expect(storedAntigravityReading(h.getVault().accounts[0]!, target, 'darwin')).toBeNull()
  expect(
    storedAntigravityReading(h.getVault().accounts[0]!, target, 'linux')?.session?.usedPercent
  ).toBe(77)

  // Untagged legacy host readings are also ignored on darwin host, but preserved on linux/win32/wsl.
  const untagged = {
    ...h.getVault().accounts[0]!,
    usage: [{ target, rateLimits: okAt(58, 300) }]
  }
  expect(storedAntigravityReading(untagged, target, 'darwin')).toBeNull()
  expect(storedAntigravityReading(untagged, target, 'linux')?.session?.usedPercent).toBe(58)
  expect(storedAntigravityReading(untagged, target, 'win32')?.session?.usedPercent).toBe(58)
  const wslTarget = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
  const untaggedWsl = {
    ...h.getVault().accounts[0]!,
    usage: [{ target: wslTarget, rateLimits: okAt(41, 300) }]
  }
  expect(storedAntigravityReading(untaggedWsl, wslTarget, 'darwin')?.session?.usedPercent).toBe(41)

  // Seeding or recording an active reading stamps source='active' and replaces an untrusted darwin reading.
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  try {
    await h.service.runPromptFreeUsageOp((deps) =>
      seedAntigravityCachedUsage(deps, target, accountId, okAt(19, 150))
    )
    const activeEntry = sanitizeStoredAntigravityUsage(h.getVault().accounts[0]?.usage)
    expect(activeEntry?.[0]?.source).toBe('active')
    expect(
      storedAntigravityReading(h.getVault().accounts[0]!, target, 'darwin')?.session?.usedPercent
    ).toBe(19)
  } finally {
    platformSpy.mockRestore()
  }
})
