import { describe, expect, it, vi } from 'vitest'
import { flushRepoRemovalAndNotify } from './repo-removal-persistence'

describe('flushRepoRemovalAndNotify', () => {
  it('flushes only the requested generation and notifies after a rejected save', async () => {
    const flush = vi.fn(async () => {
      throw new Error('profile write failed')
    })
    const notify = vi.fn()

    await expect(flushRepoRemovalAndNotify(flush, () => {}, notify)).rejects.toThrow(
      'profile write failed'
    )

    expect(flush).toHaveBeenCalledWith({ drainToStableGeneration: false })
    expect(notify).toHaveBeenCalledOnce()
  })

  it('attempts the profile flush and notifies when the overlay write rejects', async () => {
    const flush = vi.fn(async () => {})
    const flushOverlay = vi.fn(() => {
      throw new Error('overlay write failed')
    })
    const notify = vi.fn()

    await expect(flushRepoRemovalAndNotify(flush, flushOverlay, notify)).rejects.toThrow(
      'overlay write failed'
    )

    expect(flush).toHaveBeenCalledWith({ drainToStableGeneration: false })
    expect(notify).toHaveBeenCalledOnce()
  })
})
