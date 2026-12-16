import { expect, it } from 'vitest'
import { CnbTaskRequests } from './cnb-task-requests'

it('keeps stopping processes in the global budget and automatically admits the next read', async () => {
  const requests = new CnbTaskRequests()
  const signals: AbortSignal[] = []
  const { promise, resolve } = Promise.withResolvers<void>()
  const reads = [1, 2, 3, 4].map((id) =>
    requests.run(id, 'same', (signal) => {
      signals.push(signal)
      return promise
    })
  )
  requests.cancel(2, 'same')
  const next = requests.run(5, 'new', async (signal) => signals.push(signal))
  expect(signals.map((signal) => signal.aborted)).toEqual([false, true, false, false])
  resolve()
  await Promise.all(reads)
  await expect(next).resolves.toBe(5)
})

it('lets other windows run while one is saturated and bounds its cancellable queue', async () => {
  const requests = new CnbTaskRequests()
  const { promise, resolve } = Promise.withResolvers<void>()
  const starts: string[] = []
  const run = (sender: number, id: string) =>
    requests.run(sender, id, () => {
      starts.push(id)
      return promise
    })
  const reads = ['a', 'b', 'c', 'd', 'e'].map((id) => run(1, id))
  const cancelled = run(1, 'f')
  await expect(run(1, 'overflow')).resolves.toBeNull()
  requests.cancel(1, 'f')
  await expect(cancelled).rejects.toThrow('cancelled')
  reads.push(run(2, 'g'), run(2, 'h'), run(3, 'i'))
  expect(starts).toEqual(['a', 'b', 'g', 'h'])
  resolve()
  await Promise.all(reads)
  expect(starts).toEqual(['a', 'b', 'g', 'h', 'c', 'd', 'i', 'e'])
})
