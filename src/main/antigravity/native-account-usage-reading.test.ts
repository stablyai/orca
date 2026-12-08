import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'
import {
  antigravityUsageLoginFingerprint,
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

it('keeps an unsaved login bound when agy refreshes its access token and drops the ID token', async () => {
  const h = harness(credential('a'))
  const fingerprint = async () => {
    const snapshot = await h.service.runPromptFreeUsageOp((deps) =>
      readAntigravityUsageSnapshot(deps, target)
    )
    if (!snapshot?.login) {
      throw new Error('Expected a prompt-free login')
    }
    const binding = antigravityUsageLoginFingerprint(snapshot.login)
    expect(binding).toBeTruthy()
    return binding
  }
  const original = await fingerprint()

  h.setNative(refreshedWithoutIdToken(2))
  expect(await fingerprint()).toBe(original)

  h.setNative(credential('b', 3))
  expect(await fingerprint()).not.toBe(original)
})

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
