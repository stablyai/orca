import { expect, it } from 'vitest'
import { parseMistralVibeUsage } from './mistral-vibe-usage-response'

it('decodes the app-server allowance without leaking account fields or inventing an API allowance', () => {
  const reading = parseMistralVibeUsage({
    account: {
      status: 'ready',
      plan: { kind: 'chat', name: 'INDIVIDUAL', title: 'Pro' },
      budget: { usagePercentage: 34.5, resetAt: '2027-01-01T00:00:00Z', paygEnabled: false },
      apiKey: { preview: 'sensitive-preview', scope: 'vibe' }
    }
  })
  expect(reading.monthly).toEqual({
    usedPercent: 34.5,
    windowMinutes: 43200,
    resetsAt: 1798761600000,
    resetDescription: null
  })
  expect(reading.status).toBe('ok')
  expect(reading.planType).toBe('Pro')
  expect(JSON.stringify(reading)).not.toContain('sensitive-preview')
  const api = parseMistralVibeUsage({
    account: { status: 'ready', plan: { kind: 'api', name: 'API' }, budget: null }
  })
  expect(api.status).toBe('unavailable')
  expect(api.monthly).toBeNull()
})

it('bounds overage for usage consumers and rejects malformed or signed-out quota', () => {
  expect(
    parseMistralVibeUsage({
      account: { status: 'ready', budget: { usagePercentage: 120, resetAt: 'invalid' } }
    }).monthly
  ).toEqual({ usedPercent: 100, windowMinutes: 43200, resetsAt: null, resetDescription: null })
  const malformed = parseMistralVibeUsage({
    account: { status: 'ready', budget: { usagePercentage: 'secret' } }
  })
  expect(malformed.status).toBe('error')
  expect(malformed.monthly).toBeNull()
  expect(JSON.stringify(malformed)).not.toContain('secret')
  const signedOut = parseMistralVibeUsage({
    account: { status: 'unauthorized', budget: { usagePercentage: 25 } }
  })
  expect(signedOut.monthly).toBeNull()
  expect(signedOut.usageMetadata?.failureKind).toBe('missing-credentials')
})
