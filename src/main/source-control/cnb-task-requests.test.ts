import { expect, it } from 'vitest'
import { CnbTaskRequests } from './cnb-task-requests'

it('isolates cancellations by sender and counts stopping processes until exit', async () => {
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
  expect(signals.map((signal) => signal.aborted)).toEqual([false, true, false, false])
  await expect(requests.run(5, 'new', async () => 1)).rejects.toThrow('busy')
  resolve()
  await Promise.all(reads)
  await expect(requests.run(5, 'new', async () => 1)).resolves.toBe(1)
})
