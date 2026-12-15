import * as fs from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { probeSocketConnect } from './daemon-endpoint-probe'

it.skipIf(process.platform === 'win32')(
  'never treats a late Unix lookup as proof of absence',
  async () => {
    vi.useFakeTimers()
    const lookup = Promise.withResolvers<never>()
    const stat = vi.spyOn(fs, 'lstat').mockReturnValue(lookup.promise)
    try {
      const controller = new AbortController()
      const cancelled = probeSocketConnect('/pending', { signal: controller.signal })
      controller.abort(new Error('cancelled lookup'))
      await expect(cancelled).rejects.toThrow('cancelled lookup')
      const result = probeSocketConnect('/pending', { timeoutMs: 5 })
      await vi.advanceTimersByTimeAsync(5)
      lookup.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }))
      await expect(result).resolves.toBe('unknown')
      await expect(probeSocketConnect('/missing')).resolves.toBe('missing')
    } finally {
      stat.mockRestore()
      vi.useRealTimers()
    }
  }
)
