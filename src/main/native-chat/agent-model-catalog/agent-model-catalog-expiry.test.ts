import { expect, it, vi } from 'vitest'
import { EXPIRING_AGENT_MODEL_LISTING_TTL_MS } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { harness, listing } from './agent-model-catalog-account-list-test-support'
import { AgentModelCatalogListingDeferredError } from './agent-model-catalog-failures'
import {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  AgentModelCatalogStore
} from './agent-model-catalog-store'

async function expiredCatalog(agent: 'claude' | 'kimi' = 'claude') {
  const clock = { now: 1_000_000 }
  const run = vi.fn(async () => listing(['model-a', 'model-b'], 'model-a'))
  const resolve = vi.fn(async (_home: unknown, cwd?: string) => ({
    identity: { command: agent, cwd },
    inputStamp: 'unchanged',
    run
  }))
  const { service } = harness(agent, {
    store: new AgentModelCatalogStore({ now: () => clock.now }),
    probes: { [agent]: Object.assign(run, { resolve }) }
  })
  await service.read({ agent, waitForListing: true })
  clock.now += EXPIRING_AGENT_MODEL_LISTING_TTL_MS
  run.mockClear()
  const read = async (waitForListing: boolean) => {
    const result = await service.demandAndRead({ agent, waitForListing })
    return result.origin === 'unknown'
      ? []
      : result.models.map((model) => `${model.id}${model.isDefault ? '*' : ''}`)
  }
  return { clock, run, read }
}

it('keeps an expired listing and its default while one shared re-list runs', async () => {
  const { run, read } = await expiredCatalog()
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

it('re-lists an expired kimi catalog once for concurrent readers with unchanged inputs', async () => {
  const { run, read } = await expiredCatalog('kimi')
  const relist = Promise.withResolvers<ReturnType<typeof listing>>()
  run.mockImplementation(() => relist.promise)

  expect(await read(false)).toEqual(['model-a*', 'model-b'])
  const waiting = [read(true), read(true)]
  relist.resolve(listing(['model-a', 'model-b', 'model-c']))
  for (const answer of await Promise.all(waiting)) {
    expect(answer).toEqual(['model-a*', 'model-b', 'model-c'])
  }
  expect(run).toHaveBeenCalledTimes(1)
})

it.each([
  ['deferred', new AgentModelCatalogListingDeferredError('Claude login renewal is due')],
  ['failed', new Error('offline')]
])('keeps the default through a %s re-list and holds the next one', async (_outcome, error) => {
  const { clock, run, read } = await expiredCatalog()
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
