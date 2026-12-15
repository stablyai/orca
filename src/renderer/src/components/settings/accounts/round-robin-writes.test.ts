import { expect, it } from 'vitest'
import {
  roundRobinWritePending,
  subscribeRoundRobinWrite,
  writeRoundRobinSettings
} from './round-robin-writes'

it('holds the shared policy write across subscribers and releases it after a failed save', async () => {
  const ack = Promise.withResolvers<void>()
  const changes: boolean[] = []
  const observe = () => subscribeRoundRobinWrite(() => changes.push(roundRobinWritePending()))
  const close = observe()
  let saved = 'original'
  const first = writeRoundRobinSettings(async () => {
    saved = 'codex'
    await ack.promise
  })
  close()
  expect(roundRobinWritePending()).toBe(true)
  const reopen = observe()
  try {
    await writeRoundRobinSettings(() => {
      saved = 'stale replacement'
    })
    expect(saved).toBe('codex')
    ack.resolve()
    await first
    await expect(
      writeRoundRobinSettings(async () => {
        throw new Error('offline')
      })
    ).rejects.toThrow('offline')
    expect(changes).toEqual([true, false, true, false])
    expect(roundRobinWritePending()).toBe(false)
  } finally {
    reopen()
  }
})
