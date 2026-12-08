import { expect, it } from 'vitest'
import { CachedScan } from './cached-scan'

it('waits for a refresh before returning a previously stale cached value', async () => {
  let demand = true
  let result = Promise.resolve('before')
  const scan = new CachedScan({
    scan: () => result,
    demand: () => demand,
    applied: () => {},
    label: 'test'
  })
  await scan.settled()
  demand = false
  scan.request()

  const refresh = Promise.withResolvers<string>()
  result = refresh.promise
  const observed = Promise.all([
    scan.ready().then(() => scan.current),
    scan.ready().then(() => scan.current)
  ])
  await Promise.resolve()
  refresh.resolve('after')

  await expect(observed).resolves.toEqual(['after', 'after'])

  await scan.settled()
  demand = true
  const older = Promise.withResolvers<string>()
  result = older.promise
  scan.request()
  demand = false
  scan.request()
  const afterInvalidation = Promise.all([
    scan.ready().then(() => scan.current),
    scan.ready().then(() => scan.current)
  ])
  result = Promise.resolve('after invalidation')
  older.resolve('before invalidation')

  await expect(afterInvalidation).resolves.toEqual(['after invalidation', 'after invalidation'])
})

it('shares the initial scan with concurrent ready readers', async () => {
  const initial = Promise.withResolvers<string>()
  let result = initial.promise
  const scan = new CachedScan({
    scan: () => result,
    demand: () => true,
    applied: () => {},
    label: 'test'
  })
  scan.request()
  const observed = Promise.all([
    scan.ready().then(() => scan.current),
    scan.ready().then(() => scan.current)
  ])
  result = Promise.resolve('unnecessary second scan')
  initial.resolve('initial')

  await expect(observed).resolves.toEqual(['initial', 'initial'])
})
