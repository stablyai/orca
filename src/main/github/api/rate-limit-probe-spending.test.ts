import { afterEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  _resetRateLimitCache,
  getRateLimit,
  noteRateLimitSpend,
  rateLimitGuard
} from './rate-limit'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

afterEach(_resetRateLimitCache)

it('preserves quota spent while an older rate-limit probe is in flight', async () => {
  const snapshot = {
    stdout: JSON.stringify({
      resources: { core: { limit: 5000, remaining: 52, reset: 4_000_000_000 } }
    }),
    stderr: ''
  }
  vi.mocked(ghExecFileAsync).mockResolvedValueOnce(snapshot)
  await getRateLimit({ force: true })

  const response = Promise.withResolvers<typeof snapshot>()
  vi.mocked(ghExecFileAsync).mockReturnValueOnce(response.promise)
  const refreshing = getRateLimit({ force: true })
  noteRateLimitSpend('core', 3)
  response.resolve(snapshot)
  await refreshing

  expect(rateLimitGuard('core')).toEqual({
    blocked: true,
    remaining: 49,
    limit: 5000,
    resetAt: 4_000_000_000
  })

  const reset = Promise.withResolvers<typeof snapshot>()
  vi.mocked(ghExecFileAsync).mockReturnValueOnce(reset.promise)
  const nextWindow = getRateLimit({ force: true })
  noteRateLimitSpend('core')
  reset.resolve({
    ...snapshot,
    stdout: JSON.stringify({
      resources: { core: { limit: 5000, remaining: 5000, reset: 4_000_003_600 } }
    })
  })
  await nextWindow
  expect(rateLimitGuard('core')).toEqual({ blocked: false })
})
