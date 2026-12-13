import { expect, it } from 'vitest'
import { harness, ids, listing } from './agent-model-catalog-account-list-test-support'

it('a warm reopen answers once its refresh checked inputs, so changed inputs report listing', async () => {
  const { service, resolve, resolveScope, byFolder, runs } = harness('codex')
  let stamp = 'catalog-v1'
  resolve.mockImplementation(async (...args) => ({
    ...(await resolveScope(...args)),
    inputStamp: stamp
  }))
  const params = { agent: 'codex', sessionId: 'a' }
  expect(ids(await service.read({ ...params, waitForListing: true }))).toEqual([
    'gpt-a',
    'gpt-b',
    'gpt-c'
  ])
  // Waits for the warming refresh to finish, so each reopen starts its own.
  await service.demand(params)

  const resolves = resolve.mock.calls.length
  const unchanged = await service.demandAndRead(params)
  expect(ids(unchanged)).toEqual(['gpt-a', 'gpt-b', 'gpt-c'])
  expect(unchanged.listingInProgress).toBeUndefined()
  // It answered after its own refresh checked the inputs, not before.
  expect(resolve).toHaveBeenCalledTimes(resolves + 1)
  await service.demand(params)

  stamp = 'catalog-v2'
  for (const folder of Object.keys(byFolder)) {
    byFolder[folder] = listing(['gpt-a', 'gpt-b', 'gpt-c', 'gpt-d'])
  }
  const listed = runs.length
  const reopened = await service.demandAndRead(params)
  expect(ids(reopened)).toEqual(['gpt-a', 'gpt-b', 'gpt-c'])
  expect(reopened.listingInProgress).toBe(true)

  const followed = await service.read({ ...params, waitForListing: true })
  expect(ids(followed)).toEqual(['gpt-a', 'gpt-b', 'gpt-c', 'gpt-d'])
  expect(followed.listingInProgress).toBeUndefined()
  expect(runs.length).toBe(listed + 1)
})

it('a reopen whose input check outlasts the wait reports listing, and the follow-up gets new rows', async () => {
  const { service, resolve, resolveScope, byFolder, holdScope } = harness('codex')
  let stamp = 'catalog-v1'
  resolve.mockImplementation(async (...args) => ({
    ...(await resolveScope(...args)),
    inputStamp: stamp
  }))
  const params = { agent: 'codex', sessionId: 'a' }
  await service.read({ ...params, waitForListing: true })
  await service.demand(params)

  stamp = 'catalog-v2'
  for (const folder of Object.keys(byFolder)) {
    byFolder[folder] = listing(['gpt-a', 'gpt-b', 'gpt-c', 'gpt-d'])
  }
  const release = holdScope()
  const reopened = await service.demandAndRead(params)
  expect(ids(reopened)).toEqual(['gpt-a', 'gpt-b', 'gpt-c'])
  expect(reopened.listingInProgress).toBe(true)

  release()
  const followed = await service.read({ ...params, waitForListing: true })
  expect(ids(followed)).toEqual(['gpt-a', 'gpt-b', 'gpt-c', 'gpt-d'])
  expect(followed.listingInProgress).toBeUndefined()
})
