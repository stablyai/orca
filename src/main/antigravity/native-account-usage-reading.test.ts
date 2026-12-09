import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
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

it('preserves macOS keychain account attribution across in-place OAuth token refreshes (#60744)', async () => {
  let fingerprint = 'fp-initial'
  let createdAt = '20261201120000Z'
  const h = harness(credential('a', 1), { keychain: true })
  h.backend.readWithoutPrompt = async () => ({
    fingerprint,
    createdAt,
    stableFrom: 0,
    settled: true
  })

  const id = (await h.service.addCurrentAccount()).activeAccountId!
  const before = (await h.service.runPromptFreeUsageOp(
    (deps) => readAntigravityUsageSnapshot(deps, target, true),
    'parallel'
  ))!
  expect(before.login?.accountId).toBe(id)

  // agy refreshes its OAuth token in-place: mdat/fingerprint rotates while cdat stays identical.
  fingerprint = 'fp-refreshed'
  const okReading: ProviderRateLimits = {
    provider: 'antigravity',
    session: { usedPercent: 18, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 4_000_000_000_001,
    status: 'ok',
    error: null
  }
  const recorded = (await h.service.runPromptFreeUsageOp(
    (deps) => recordAntigravityUsageReading(deps, target, before.login!, okReading),
    'parallel'
  ))!
  expect(recorded.switched).toBe(false)
  expect(recorded.account?.id).toBe(id)
  expect(
    h.getVault().accounts.find((a) => a.id === id)?.usage?.[0]?.rateLimits.session?.usedPercent
  ).toBe(18)

  // A recreated keychain item (new login) rotates both fingerprint and cdat and must not match.
  fingerprint = 'fp-new-login'
  createdAt = '20261201130000Z'
  const afterNewLogin = (await h.service.runPromptFreeUsageOp(
    (deps) => readAntigravityUsageSnapshot(deps, target, false),
    'parallel'
  ))!
  expect(afterNewLogin.login?.accountId).toBeNull()
})

it('never misattributes an Orca keychain switch (-U keeping cdat) to the displaced account (#60744)', async () => {
  let fingerprint = 'fp-a'
  const stableCreatedAt = '20261201120000Z'
  let settled = true
  let writes = 0
  const h = harness(credential('a', 1), { keychain: true })
  const originalWrite = h.backend.write
  h.backend.write = async (contents, expected) => {
    await originalWrite(contents, expected)
    fingerprint = `fp-after-write-${++writes}`
  }
  h.backend.readWithoutPrompt = async () => ({
    fingerprint,
    createdAt: stableCreatedAt,
    stableFrom: 0,
    settled
  })

  const idA = (await h.service.addCurrentAccount()).activeAccountId!
  h.setNative(credential('b', 1))
  fingerprint = 'fp-b'
  const idB = (await h.service.addCurrentAccount()).activeAccountId!

  // Switch B -> A with settled readback: verifiedLogin updates to A and a stale B read reports switched.
  const beforeB = (await h.service.runPromptFreeUsageOp(
    (deps) => readAntigravityUsageSnapshot(deps, target, true),
    'parallel'
  ))!
  expect(beforeB.login?.accountId).toBe(idB)
  await h.service.selectAccount(idA)
  expect((await h.service.listAccounts()).activeAccountId).toBe(idA)

  const staleBResult = (await h.service.runPromptFreeUsageOp(
    (deps) => recordAntigravityUsageReading(deps, target, beforeB.login!, signedOut),
    'parallel'
  ))!
  expect(staleBResult.switched).toBe(true)

  // Switch A -> B with unsettled readback (simulating brief access): must report unread, never A.
  settled = false
  await h.service.selectAccount(idB)
  settled = true
  const listedAfterUnsettled = await h.service.listAccounts()
  expect(listedAfterUnsettled.activeAccountId).toBeNull()
  expect(listedAfterUnsettled.currentAccount?.unread).toBe(true)
})
