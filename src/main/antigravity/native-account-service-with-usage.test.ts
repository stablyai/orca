import { expect, it, vi } from 'vitest'
import { AntigravityAccountServiceWithUsage } from './native-account-service-with-usage'
import { credential, harness } from './native-account-test-fixtures'

const reading = {
  provider: 'antigravity' as const,
  session: null,
  weekly: null,
  updatedAt: 1,
  error: null,
  status: 'ok' as const,
  buckets: [
    {
      id: 'gemini-models',
      name: 'gemini-models',
      label: 'Gemini Models',
      usedPercent: 25,
      windowMinutes: 10_080,
      resetsAt: null,
      resetDescription: null
    }
  ]
}

it('lists saved usage accounts without reading a macOS keychain secret in the background', async () => {
  const h = harness(credential('a'))
  await h.service.addCurrentAccount()
  const backend = {
    ...h.backend,
    readWithoutPrompt: vi.fn(async () => ({
      fingerprint: 'current-keychain-revision',
      stableFrom: 0,
      settled: true
    }))
  }
  vi.mocked(h.backend.read).mockClear()
  const service = new AntigravityAccountServiceWithUsage(
    h.store,
    backend,
    Date.now,
    h.lookupIdentity
  )

  const read = await service.beginUsageRead()

  expect(h.backend.read).not.toHaveBeenCalled()
  expect(read).toMatchObject({
    login: null,
    accounts: [{ active: false, rateLimits: null }]
  })
})

it('does not persist a reading when the fetch crossed an account switch and returned', async () => {
  const h = harness(credential('a'))
  await h.service.addCurrentAccount()
  const service = new AntigravityAccountServiceWithUsage(
    h.store,
    h.backend,
    Date.now,
    h.lookupIdentity
  )
  const start = await service.beginUsageRead()
  if (!start?.login) {
    throw new Error('saved account was not active')
  }
  let generation = 0
  const fetchGeneration = generation

  h.setNative(credential('b'))
  generation += 1
  h.setNative(credential('a'))
  generation += 1
  const finish = await service.finishUsageRead(
    start.login,
    reading,
    () => generation === fetchGeneration
  )

  expect(finish).toEqual({ switched: true })
  expect((await h.store.read()).accounts[0]?.usage).toBeUndefined()
})
