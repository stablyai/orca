import { expect, it, vi } from 'vitest'

it('preserves input across a veto but refuses pending and new input after shutdown commits', async () => {
  const { PtyInputQueue } = await import('./input-queue')
  const quit = await import('../../startup/quit/host-shutdown-state')
  const queue = new PtyInputQueue()
  const writes: string[] = []
  const submit = (text: string) =>
    queue.run(
      'shell',
      () => {
        writes.push(text)
        return true
      },
      () => false
    )
  try {
    quit.markHostQuitPending()
    expect(submit('pending')).toBe(true)
    quit.clearHostQuitPending()
    const blocked = Promise.withResolvers<boolean>()
    const first = queue.run(
      'shell',
      () => blocked.promise,
      () => false
    )
    const queued = submit('queued')
    const ready = Promise.withResolvers<void>()
    const claim = Promise.withResolvers<boolean>()
    const refused: string[] = []
    const cold = new PtyInputQueue(() => ready.promise)
    const waiting = [
      cold.run(
        'shell',
        () => true,
        () => {
          refused.push('import')
          return false
        }
      ),
      queue.run(
        'other',
        () => true,
        () => {
          refused.push('claim')
          return false
        },
        claim.promise
      )
    ]
    quit.markHostShuttingDown()
    expect(await Promise.all([queued, ...waiting])).toEqual([false, false, false])
    ready.resolve()
    claim.resolve(true)
    blocked.resolve(true)
    expect(await first).toBe(true)
    expect(refused).toEqual(['import', 'claim'])
    expect(await submit('late')).toBe(false)
    expect(writes).toEqual(['pending'])
  } finally {
    vi.resetModules()
  }
})

it('refuses queued commands on ID reuse and preserves in-flight settlement', async () => {
  const { PtyInputQueue } = await import('./input-queue')
  const queue = new PtyInputQueue()
  const provider = Promise.withResolvers<boolean>()
  const refused = () => false
  const first = queue.run('shell', () => provider.promise, refused)
  const writes: string[] = []
  const submit = (data: string) =>
    queue.run(
      'shell',
      () => {
        writes.push(data)
        return true
      },
      refused
    )
  const queued = submit('old command')
  queue.delete('shell')
  expect(submit('new command')).toBe(true)
  expect(await queued).toBe(false)
  provider.resolve(true)
  expect(await first).toBe(true)
  expect(writes).toEqual(['new command'])
})
