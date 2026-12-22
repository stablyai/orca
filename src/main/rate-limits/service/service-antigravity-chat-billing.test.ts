import { expect, it, vi } from 'vitest'
import type {
  AntigravityChatBilledMethod,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

class SeededService extends RateLimitService {
  seed(antigravity: ProviderRateLimits): void {
    this.state = { ...this.state, antigravity }
  }
}

const planReading: ProviderRateLimits = {
  provider: 'antigravity',
  session: { usedPercent: 33, windowMinutes: 300, resetsAt: 1, resetDescription: null },
  weekly: { usedPercent: 18, windowMinutes: 10_080, resetsAt: 2, resetDescription: null },
  updatedAt: 1,
  error: null,
  status: 'ok',
  usageMetadata: {
    account: { id: 'acct', email: 'alex@example.com' },
    authProvenance: 'wsl:ubuntu'
  }
}

it('publishes the billing source instead of plan windows while chats bill a key, and republishes on a switch', async () => {
  const service = new SeededService()
  service.seed(planReading)
  let method: AntigravityChatBilledMethod | undefined
  let switched = (): void => {}
  service.followAntigravityChatBilling(
    () => method,
    (listener) => {
      switched = listener
    }
  )
  expect((await service.getState()).antigravity).toBe(planReading)

  const published: (ProviderRateLimits | null)[] = []
  service.onStateChange(({ rateLimits }) => published.push(rateLimits.antigravity))
  method = 'gemini-api-key'
  switched()
  await vi.waitFor(() => expect(published).toHaveLength(1))

  // Chats don't spend the plan, so its windows must not be shown as their usage.
  expect(published[0]).toEqual({
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'unavailable',
    usageMetadata: { chatBilledMethod: 'gemini-api-key', authProvenance: 'wsl:ubuntu' }
  })
  // A save that keeps the billed source (say, another project) publishes nothing.
  switched()
  await new Promise((resolve) => setImmediate(resolve))
  expect(published).toHaveLength(1)
  // One object per reading: a republish must not re-render every usage surface.
  expect((await service.getState()).antigravity).toBe(published[0])
})
