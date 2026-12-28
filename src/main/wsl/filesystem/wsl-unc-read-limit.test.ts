import { expect, it } from 'vitest'
import { withWslReadPermit } from './wsl-unc-read-limit'

it('admits a file open and a drive lookup before a background backlog can drain', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const signal = new AbortController().signal
  const active = withWslReadPermit(
    'Ubuntu',
    signal,
    () => {
      started.resolve()
      return release.promise
    },
    'background'
  )
  await started.promise
  const order: string[] = []
  const enqueue = (mode: 'background' | 'wake' | 'lookup') =>
    withWslReadPermit('ubuntu', signal, async () => order.push(mode), mode)
  const backlog = Array.from({ length: 4 }, () => enqueue('background'))
  const open = enqueue('wake')
  const lookup = enqueue('lookup')
  release.resolve()
  await Promise.all([active, ...backlog, open, lookup])
  expect(order.slice(0, 3)).toEqual(expect.arrayContaining(['wake', 'lookup']))
})
