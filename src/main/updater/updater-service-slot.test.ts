import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('./updater-service')
  vi.resetModules()
})

describe('loadUpdaterService', () => {
  it('retries the import after a failed load instead of caching the rejection', async () => {
    vi.resetModules()
    vi.doMock('./updater-service', () => {
      throw new Error('simulated chunk load failure')
    })
    const { loadUpdaterService } = await import('./updater-service-slot')
    await expect(loadUpdaterService()).rejects.toThrow()

    vi.doMock('./updater-service', () => ({ loaded: true }))
    await expect(loadUpdaterService()).resolves.toEqual({ loaded: true })
  })
})
