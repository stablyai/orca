import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { ProviderUsageGate } from './provider-usage-gate'
import type { InternalRateLimitState, ProviderUsagePolicy } from './service-types'

const NOW = Date.parse('2026-06-01T00:00:00Z')

function windowAt(usedPercent: number, resetsAt: number) {
  return { usedPercent, windowMinutes: 43_200, resetsAt, resetDescription: null }
}

function copilotReading(aicResetsAt: number, chatResetsAt: number): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: windowAt(40, aicResetsAt),
    weekly: null,
    buckets: [
      { name: 'AIC', ...windowAt(40, aicResetsAt) },
      { name: 'Chat', ...windowAt(10, chatResetsAt) }
    ],
    updatedAt: NOW,
    error: null,
    status: 'ok'
  }
}

function stateWith(copilot: ProviderRateLimits | null): InternalRateLimitState {
  return {
    claude: null,
    codex: null,
    opencodeGo: null,
    kimi: null,
    minimax: null,
    grok: null,
    antigravity: null,
    cursor: null,
    zcode: null,
    muse: null,
    copilot
  }
}

function gateWith(policy: { copilot: ProviderUsagePolicy }): ProviderUsageGate {
  const gate = new ProviderUsageGate()
  gate.setProviderUsagePolicyResolver((provider) =>
    provider === 'copilot' ? policy.copilot : 'enabled'
  )
  return gate
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

function reenable(saved: ProviderRateLimits, at: number): ProviderRateLimits | null {
  const policy: { copilot: ProviderUsagePolicy } = { copilot: 'disabled' }
  const gate = gateWith(policy)
  const disabled = gate.reconcileState(stateWith(saved), false, () => undefined)
  expect(disabled.nextState.copilot).toBe(providerDisabledUsageSnapshot('copilot'))
  vi.setSystemTime(at)
  policy.copilot = 'enabled'
  return gate.reconcileState(disabled.nextState, false, () => undefined).nextState.copilot
}

it('drops an AIC window that reset while Copilot was hidden and keeps a current Chat window', () => {
  const restored = reenable(copilotReading(NOW + 1_000, NOW + 86_400_000), NOW + 2_000)
  expect(restored?.status).toBe('ok')
  expect(restored?.session).toBeNull()
  expect(restored?.buckets).toEqual([{ name: 'Chat', ...windowAt(10, NOW + 86_400_000) }])
  expect(restored?.usageMetadata?.copilotUnconfirmed).toBe(true)
  expect(restored?.usageMetadata?.copilotLogin).toBeUndefined()
})

it('does not restore an AIC percentage when every Copilot window has reset', () => {
  const restored = reenable(copilotReading(NOW + 1_000, NOW + 1_000), NOW + 1_000)
  expect(restored?.status).toBe('unavailable')
  expect(restored?.session).toBeNull()
  expect(restored?.buckets).toBeUndefined()
  expect(restored?.usageMetadata?.copilotUnconfirmed).toBe(true)
  expect(restored).not.toBe(providerDisabledUsageSnapshot('copilot'))
})

it('does not restore AIC remaining with the unconfirmed flag when Chat is still current', () => {
  const restored = reenable(copilotReading(NOW + 86_400_000, NOW + 86_400_000), NOW + 1_000)
  expect(restored?.status).toBe('ok')
  expect(restored?.session).toBeNull()
  expect(restored?.buckets).toEqual([{ name: 'Chat', ...windowAt(10, NOW + 86_400_000) }])
  expect(JSON.stringify(restored)).not.toContain('AIC')
  expect(restored?.usageMetadata?.copilotUnconfirmed).toBe(true)
  expect(restored?.usageMetadata?.copilotLogin).toBeUndefined()
})

it('does not restore an AIC session when Copilot has no separate current window', () => {
  const saved = copilotReading(NOW + 86_400_000, NOW + 1_000)
  saved.buckets = [{ name: 'AIC', ...windowAt(40, NOW + 86_400_000) }]
  const restored = reenable(saved, NOW + 2_000)
  expect(restored?.status).toBe('unavailable')
  expect(restored?.session).toBeNull()
  expect(restored?.buckets).toBeUndefined()
  expect(JSON.stringify(restored)).not.toContain('AIC')
  expect(restored?.usageMetadata?.copilotUnconfirmed).toBe(true)
  expect(restored).not.toBe(providerDisabledUsageSnapshot('copilot'))
})

it('restores another provider without dropping its window or buckets', () => {
  const saved: ProviderRateLimits = {
    provider: 'grok',
    session: windowAt(12, NOW - 1_000),
    weekly: null,
    buckets: [{ name: 'AIC', ...windowAt(40, NOW + 86_400_000) }],
    updatedAt: NOW,
    error: null,
    status: 'ok'
  }
  const policy: { grok: ProviderUsagePolicy } = { grok: 'disabled' }
  const gate = new ProviderUsageGate()
  gate.setProviderUsagePolicyResolver((provider) => (provider === 'grok' ? policy.grok : 'enabled'))
  const initial = stateWith(null)
  initial.grok = saved
  const disabled = gate.reconcileState(initial, false, () => undefined)
  expect(disabled.nextState.grok).toBe(providerDisabledUsageSnapshot('grok'))
  policy.grok = 'enabled'
  const restored = gate.reconcileState(disabled.nextState, false, () => undefined).nextState.grok
  expect(restored).toBe(saved)
  expect(restored?.session?.usedPercent).toBe(12)
  expect(restored?.buckets?.[0]?.name).toBe('AIC')
})
