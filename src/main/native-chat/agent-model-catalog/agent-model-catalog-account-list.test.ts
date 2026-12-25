import { expect, it } from 'vitest'
import { seedAccountList } from './agent-model-catalog-account-list'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const models = (ids: string[]): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))

const signedIn: AgentModelCatalogSuccess = {
  origin: 'probe',
  complete: true,
  models: models(['claude-sonnet', 'gateway-model'])
}
const signedOut: AgentModelCatalogSuccess = {
  origin: 'probe',
  complete: true,
  models: models(['claude-sonnet']),
  unavailable: { reason: 'notSignedIn', account: 'system' }
}

function recordProbe(store: AgentModelCatalogStore, success: AgentModelCatalogSuccess): void {
  store.recordSuccess('exact', 'claude', success, 'discovery')
}

function seed(store: AgentModelCatalogStore): void {
  seedAccountList(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seedAccountList reads only deps.store.
    { store } as unknown as AgentModelCatalogServiceDeps,
    { exact: true, fingerprint: 'exact', base: 'base', accountListing: true },
    'claude'
  )
}

it('does not seed the account list from a listing kept through an unavailable probe', () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  recordProbe(store, signedIn)
  recordProbe(store, signedOut)

  expect(store.get('exact')?.unavailable).toBe(true)
  expect(store.get('exact')?.models.map((model) => model.id)).toEqual([
    'claude-sonnet',
    'gateway-model'
  ])
  seed(store)
  expect(store.get('base')).toBeNull()
})

it('keeps the unavailable verdict until a probe reads the account, even in an incomplete listing', async () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  const incomplete = { ...signedOut, complete: false, unavailable: undefined }
  recordProbe(store, signedIn)
  recordProbe(store, signedOut)
  await store.refresh('exact', 'claude', async () => ({ ...incomplete, accountKnown: false }))

  expect(store.get('exact')?.unavailable).toBe(true)
  expect(store.failure('exact')?.unavailable).toEqual({ reason: 'notSignedIn', account: 'system' })
  seed(store)
  expect(store.get('base')).toBeNull()

  // Older CLIs never report a complete listing, so signing in must not wait for one.
  await store.refresh('exact', 'claude', async () => ({ ...incomplete, accountKnown: true }))
  expect(store.get('exact')?.unavailable).toBeUndefined()
  expect(store.failure('exact')).toBeNull()
})

it('clears an ordinary failure on a settled incomplete listing', () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  store.probeFailed('exact', 'claude', new Error('timed out'))
  expect(store.failure('exact')).not.toBeNull()

  recordProbe(store, { origin: 'probe', complete: false, models: models(['claude-sonnet']) })
  expect(store.failure('exact')).toBeNull()
})
