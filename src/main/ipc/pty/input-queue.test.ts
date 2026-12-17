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
    quit.markHostShuttingDown()
    blocked.resolve(true)
    expect(await first).toBe(true)
    expect(await queued).toBe(false)
    expect(await submit('late')).toBe(false)
    expect(writes).toEqual(['pending'])
  } finally {
    vi.resetModules()
  }
})
