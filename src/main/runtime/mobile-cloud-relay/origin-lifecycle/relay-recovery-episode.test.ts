import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { RelayRecoveryEpisode } from './relay-recovery-episode'

describe('RelayRecoveryEpisode.nextAttemptEnd', () => {
  it('resolves immediately when the signal is already aborted', async () => {
    const episode = new RelayRecoveryEpisode()
    const controller = new AbortController()
    controller.abort()

    await expect(episode.nextAttemptEnd(controller.signal)).resolves.toBeUndefined()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('removes the abort listener when attemptEnded settles the waiter', async () => {
    const episode = new RelayRecoveryEpisode()
    const controller = new AbortController()

    const waiting = episode.nextAttemptEnd(controller.signal)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)

    episode.attemptEnded()
    await expect(waiting).resolves.toBeUndefined()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('resolves and cleans up when the signal aborts while waiting', async () => {
    const episode = new RelayRecoveryEpisode()
    const controller = new AbortController()

    const waiting = episode.nextAttemptEnd(controller.signal)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)

    controller.abort()
    await expect(waiting).resolves.toBeUndefined()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('does not accumulate abort listeners across repeated recovery attempts', async () => {
    const episode = new RelayRecoveryEpisode()
    const controller = new AbortController()

    for (let i = 0; i < 5; i += 1) {
      const waiting = episode.nextAttemptEnd(controller.signal)
      episode.attemptEnded()
      await expect(waiting).resolves.toBeUndefined()
    }
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })
})
