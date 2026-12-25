import { expect, it } from 'vitest'
import { seedAccountList } from './agent-model-catalog-account-list'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const models = (ids: string[]): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))

const setup = { command: 'claude', env: 'none' }
const signedIn: AgentModelCatalogSuccess = {
  origin: 'probe',
  setup,
  complete: true,
  models: models(['claude-sonnet', 'gateway-model'])
}
const signedOut: AgentModelCatalogSuccess = {
  origin: 'probe',
  setup,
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

it('keeps the unavailable verdict when a later probe is incomplete', () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  recordProbe(store, signedIn)
  recordProbe(store, signedOut)
  recordProbe(store, { origin: 'probe', complete: false, models: models(['claude-sonnet']) })

  expect(store.get('exact')?.unavailable).toBe(true)
  expect(store.failure('exact')?.unavailable).toEqual({
    reason: 'notSignedIn',
    account: 'system'
  })
  seed(store)
  expect(store.get('base')).toBeNull()
})

it('leaves a doubted Claude list doubted, and the account list alone, after a half-finished check', () => {
  let now = 1000
  const store = new AgentModelCatalogStore({ now: () => now })
  recordProbe(store, signedIn)
  store.observeInputs('exact', 'before')
  store.observeInputs('exact', 'after')
  recordProbe(store, { origin: 'probe', setup, complete: false, models: models(['claude-sonnet']) })

  seed(store)
  expect(store.verified(store.get('exact')!)).toBe(false)
  expect(store.get('base')).toBeNull()
  expect(store.probeDue('exact')).toBe(false)
  now += 15 * 60_000
  expect(store.probeDue('exact')).toBe(true)
})

it('seeds the account list from a Claude that has never looked signed in', () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  recordProbe(store, signedOut)
  seed(store)
  expect(store.get('base')?.models.map((model) => model.id)).toEqual(['claude-sonnet'])
})
