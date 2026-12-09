import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'
import {
  readAntigravityUsageSnapshot,
  recordAntigravityUsageReading
} from './native-account-usage-reading'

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

  // agy refreshes in place (same cdat, new fingerprint): prompt-free attribution survives,
  // but stale expiresAt and oauthGrant are dropped, and launches still verify the secret.
  h.setNative(credential('a', 3))
  const listed = await h.service.listAccounts()
  expect(listed.activeAccountId).toBe(a)
  expect(listed.currentAccount).toMatchObject({ subject: 'a', identityKnown: true })
  expect(listed.currentAccount?.expiresIn).toBeUndefined()
  expect(listed.currentAccount?.expiredAt).toBeUndefined()
  const before = await startRead()
  expect(before.oauthGrant).toBeUndefined()
  h.setNative(credential('a', 4))
  expect((await finish(before, 40)).account?.id).toBe(a)
  expect(
    h.getVault().accounts.find((x) => x.id === a)?.usage?.[0]?.rateLimits.session?.usedPercent
  ).toBe(40)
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
  ).toBe(40)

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
  h.setNative(credential('a', 7), '20261208150000Z')
  expect((await h.service.listAccounts()).activeAccountId).toBeNull()
})

it('preserves saved email for subject-only credentials without falling back to unverified emailHint', async () => {
  const subjectOnlyCredential = (subject: string, idTokenEmail: string) => {
    const claims = {
      iss: 'https://accounts.google.com',
      sub: subject,
      email: idTokenEmail,
      email_verified: false
    }
    return JSON.stringify({
      auth_method: 'consumer',
      id_token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.synthetic`,
      id_token_email: idTokenEmail,
      token: {
        access_token: `synthetic-${subject}`,
        refresh_token: `refresh-${subject}`,
        expiry: '2030-01-01T00:00:00Z'
      }
    })
  }

  const h = harness(credential('a', 1))
  const savedId = (await h.service.addCurrentAccount()).activeAccountId!
  const readSnapshot = () =>
    h.service.runPromptFreeUsageOp((deps) => readAntigravityUsageSnapshot(deps, target), 'parallel')

  // Subject-only JWT matching a saved account keeps the saved account's email, ignoring emailHint.
  h.setNative(subjectOnlyCredential('a', 'spoofed@example.invalid'))
  const matched = await readSnapshot()
  expect(matched?.login).toMatchObject({
    kind: 'credential',
    accountId: savedId,
    email: 'a@example.invalid'
  })

  // Unmatched subject-only JWT does not fall back to unverified emailHint when identity is present.
  h.setNative(subjectOnlyCredential('b', 'unverified@example.invalid'))
  const unmatched = await readSnapshot()
  expect(unmatched?.login).toMatchObject({
    kind: 'credential',
    accountId: null,
    email: null
  })

  // When identity is absent, emailHint is still used for display when no saved email matches.
  h.setNative(refreshedWithoutIdToken(2, 'refresh-unmatched', 'hint@example.invalid'))
  const withoutIdentity = await readSnapshot()
  expect(withoutIdentity?.login).toMatchObject({
    kind: 'credential',
    accountId: null,
    email: 'hint@example.invalid'
  })
})
