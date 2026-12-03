import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isStatusBarItemAvailable } from './status-bar-agent-gating'

it('uses real quota windows after a cached negative CLI scan', () => {
  const provider: ProviderRateLimits = {
    provider: 'muse',
    session: { usedPercent: 0, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
  expect(isStatusBarItemAvailable('muse', [], provider)).toBe(true)
  expect(
    isStatusBarItemAvailable('muse', [], {
      ...provider,
      session: null,
      status: 'error',
      error: 'unreachable'
    })
  ).toBe(false)
})
