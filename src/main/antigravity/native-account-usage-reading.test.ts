import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from './native-account-service'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { credential, harness } from './native-account-test-fixtures'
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

const okLimits = (usedPercent: number, updatedAt: number): ProviderRateLimits => ({
  provider: 'antigravity',
  session: {
    usedPercent,
    windowMinutes: 300,
    resetsAt: updatedAt + 3_600_000,
    resetDescription: null
  },
  weekly: {
    usedPercent,
    windowMinutes: 10_080,
    resetsAt: updatedAt + 86_400_000,
    resetDescription: null
  },
  updatedAt,
  error: null,
  status: 'ok',
  usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance: 'host' }
})

function keychainHarness() {
  let active = credential('a', 1)
  let fingerprint = 'fp-1'
  let createdAt = '20261208133047Z'
  let writes = 0
  let vault: AntigravityAccountVault = { accounts: [], selectedAccountId: null }
  const store: AntigravityAccountStore = {
    read: vi.fn(async () => structuredClone(vault)),
    write: vi.fn(async (next) => {
      vault = structuredClone(next)
    })
  }
  const backend: AntigravityCredentialBackend = {
    read: vi.fn(async () => parseAntigravityNativeCredential(active)),
    readWithoutPrompt: vi.fn(async () => ({
      fingerprint,
      createdAt,
      stableFrom: 0,
      settled: true
    })),
    write: vi.fn(async (contents) => {
      active = contents
      writes += 1
      fingerprint = `fp-written-${writes}`
    })
  }
  const service = new AntigravityAccountService(store, backend, () => 1_700_000_000_000)
  return {
    store,
    backend,
    service,
    getVault: () => structuredClone(vault),
    setRevision: (next: { fingerprint: string; createdAt: string; contents?: string }) => {
      fingerprint = next.fingerprint
      createdAt = next.createdAt
      if (next.contents !== undefined) {
        active = next.contents
      }
    }
  }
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

it('preserves keychain account attribution across in-place token refreshes (same cdat) and drops it on new keychain items', async () => {
  const h = keychainHarness()
  const a = (await h.service.addCurrentAccount()).activeAccountId!
  h.setRevision({
    fingerprint: 'fp-b1',
    createdAt: '20261208140000Z',
    contents: credential('b', 2)
  })
  const b = (await h.service.addCurrentAccount()).activeAccountId!
  await h.service.selectAccount(a)
  vi.mocked(h.backend.read).mockClear()

  // Simulate agy refreshing the access token in-place (mdat/fingerprint changes, cdat stays '20261208140000Z').
  h.setRevision({ fingerprint: 'fp-refreshed-1', createdAt: '20261208140000Z' })
  const listed = await h.service.listAccounts()
  expect(listed.activeAccountId).toBe(a)
  expect(listed.currentAccount).toEqual({
    email: 'a@example.invalid',
    subject: 'a',
    authMethod: 'consumer',
    identityKnown: true
  })

  const before = (await h.service.runPromptFreeUsageOp(
    (deps, persist) => readAntigravityUsageSnapshot(deps, target, persist),
    'parallel'
  ))!
  expect(before.login).toMatchObject({
    kind: 'keychain',
    accountId: a,
    createdAt: '20261208140000Z'
  })
  expect(before.accounts.find((entry) => entry.accountId === a)?.active).toBe(true)

  // Simulate agy -p /usage refreshing the token in-place again mid-read.
  h.setRevision({ fingerprint: 'fp-refreshed-2', createdAt: '20261208140000Z' })
  const recorded = (await h.service.runPromptFreeUsageOp(
    (deps) =>
      recordAntigravityUsageReading(deps, target, before.login!, okLimits(45, 2_000_000_000)),
    'parallel'
  ))!
  expect(recorded.switched).toBe(false)
  expect(recorded.account).toEqual({ id: a, email: 'a@example.invalid' })
  expect(recorded.accounts).toEqual([
    expect.objectContaining({
      accountId: a,
      active: true,
      rateLimits: expect.objectContaining({ session: expect.objectContaining({ usedPercent: 45 }) })
    }),
    expect.objectContaining({ accountId: b, active: false, rateLimits: null })
  ])
  expect(h.backend.read).not.toHaveBeenCalled()

  // A recreated Keychain item (new cdat) must not inherit the old account without reading the secret.
  h.setRevision({ fingerprint: 'fp-new-item', createdAt: '20261209010000Z' })
  const afterRecreate = (await h.service.runPromptFreeUsageOp(
    (deps, persist) => readAntigravityUsageSnapshot(deps, target, persist),
    'parallel'
  ))!
  expect(afterRecreate.login).toMatchObject({ kind: 'keychain', accountId: null })
  expect(afterRecreate.accounts.every((entry) => !entry.active)).toBe(true)
  await h.service.runPromptFreeUsageOp(
    (deps) =>
      recordAntigravityUsageReading(deps, target, before.login!, okLimits(99, 3_000_000_000)),
    'parallel'
  )
  expect(
    h.getVault().accounts.find((entry) => entry.id === a)?.usage?.[0]?.rateLimits.session
      ?.usedPercent
  ).toBe(45)
})

it('clears stale verifiedLogin when an in-place keychain switch publishes but readback fails', async () => {
  const h = keychainHarness()
  const a = (await h.service.addCurrentAccount()).activeAccountId!
  h.setRevision({
    fingerprint: 'fp-b1',
    createdAt: '20261208140000Z',
    contents: credential('b', 2)
  })
  const b = (await h.service.addCurrentAccount()).activeAccountId!
  await h.service.selectAccount(a)

  const origWrite = h.backend.write
  vi.mocked(h.backend.write).mockImplementationOnce(async (contents, expected, beforeWrite) => {
    await origWrite(contents, expected, beforeWrite)
    vi.mocked(h.backend.read).mockRejectedValueOnce(new Error('keychain unavailable'))
  })

  await expect(h.service.selectAccount(b)).rejects.toThrow('keychain unavailable')
  expect(h.getVault().verifiedLogin).toBeUndefined()
  expect((await h.service.listAccounts()).activeAccountId).toBeNull()
})
