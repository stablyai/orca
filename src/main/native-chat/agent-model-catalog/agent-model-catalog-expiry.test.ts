import { expect, it, vi } from 'vitest'
import { EXPIRING_AGENT_MODEL_LISTING_TTL_MS } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { harness, listing } from './agent-model-catalog-account-list-test-support'
import { AgentModelCatalogListingDeferredError } from './agent-model-catalog-failures'
import {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  AgentModelCatalogStore
} from './agent-model-catalog-store'

async function expiredClaudeCatalog() {
  const clock = { now: 1_000_000 }
  const run = vi.fn(async () => listing(['model-a', 'model-b'], 'model-a'))
  const resolve = vi.fn(async (_home: unknown, cwd?: string) => ({
    identity: { command: 'claude', cwd },
    inputStamp: 'unchanged',
    run
  }))
  const { service } = harness('claude', {
    store: new AgentModelCatalogStore({ now: () => clock.now }),
    probes: { claude: Object.assign(run, { resolve }) }
  })
  await service.read({ agent: 'claude', waitForListing: true })
  clock.now += EXPIRING_AGENT_MODEL_LISTING_TTL_MS
  run.mockClear()
  const read = async (waitForListing: boolean) => {
    const result = await service.demandAndRead({ agent: 'claude', waitForListing })
    return result.origin === 'unknown'
      ? []
      : result.models.map((model) => `${model.id}${model.isDefault ? '*' : ''}`)
  }
  return { clock, run, read }
}

it('keeps an expired listing and its default while one shared re-list runs', async () => {
  const { run, read } = await expiredClaudeCatalog()
  const relist = Promise.withResolvers<ReturnType<typeof listing>>()
  run.mockImplementation(() => relist.promise)

  expect(await read(false)).toEqual(['model-a*', 'model-b'])
  const waiting = [read(true), read(true)]
  relist.resolve(listing(['model-a', 'model-b', 'model-c'], 'model-c'))
  for (const answer of await Promise.all(waiting)) {
    expect(answer).toEqual(['model-a', 'model-b', 'model-c*'])
  }
  expect(run).toHaveBeenCalledTimes(1)
})

it.each([
  ['deferred', new AgentModelCatalogListingDeferredError('Claude login renewal is due')],
  ['failed', new Error('offline')]
])('keeps the default through a %s re-list and holds the next one', async (_outcome, error) => {
  const { clock, run, read } = await expiredClaudeCatalog()
  run.mockRejectedValue(error)
  for (const waitForListing of [true, false, true, false]) {
    expect(await read(waitForListing)).toEqual(['model-a*', 'model-b'])
  }
  expect(run).toHaveBeenCalledTimes(1)

  run.mockResolvedValue(listing(['model-a', 'model-c'], 'model-a'))
  clock.now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
  expect(await read(true)).toEqual(['model-a*', 'model-c'])
  expect(run).toHaveBeenCalledTimes(2)
})

it.each(['codex', 'claude'] as const)(
  'relist on a warm %s catalog re-resolves via recover instead of reusing snapshot',
  async (agent) => {
    const lookups: string[] = []
    let activeModels = ['model-old']
    let resolvedCommand = `/old/${agent}`
    const run = vi.fn(async () => listing(activeModels, activeModels[0]))
    const resolve = vi.fn(async (_home: unknown, _cwd?: string, lookup = 'recover') => {
      lookups.push(lookup)
      if (lookup === 'recover' && lookups.length > 2) {
        resolvedCommand = `/new/${agent}`
        activeModels = ['model-old', 'model-new']
      }
      const next = activeModels
      return {
        identity: { command: resolvedCommand },
        inputStamp: resolvedCommand,
        run: async () => listing(next, next[0])
      }
    })
    const { service } = harness(agent, {
      store: new AgentModelCatalogStore(),
      probes: { [agent]: Object.assign(run, { resolve }) }
    })

    const initial = await service.read({ agent, waitForListing: true })
    expect(initial.origin === 'unknown' ? [] : initial.models.map((m) => m.id)).toEqual([
      'model-old'
    ])

    const beforeRelist = lookups.length
    const refreshed = await service.read({ agent, relist: true, waitForListing: true })
    expect(lookups.slice(beforeRelist)).toContain('recover')
    expect(refreshed.origin === 'unknown' ? [] : refreshed.models.map((m) => m.id)).toEqual([
      'model-old',
      'model-new'
    ])
  }
)
