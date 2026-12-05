import { expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hostUsageRows } from '../usage/host-usage-rows'
import { ownerUsageSettings, selectRosterProviders } from './status-bar-roster-providers'

it('keeps Gemini readings in host rosters under the upstream visibility and detection rules', () => {
  const reading = (
    provider: ProviderRateLimits['provider'],
    usedPercent: number
  ): ProviderRateLimits => ({
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    status: 'ok',
    error: null
  })
  const state = createEmptyRateLimitState({
    claude: reading('claude', 10),
    codex: reading('codex', 20),
    gemini: reading('gemini', 30),
    kimi: reading('kimi', 40)
  })
  const items = ['claude', 'codex', 'gemini', 'kimi'] as const
  const detected = ['claude', 'codex', 'gemini', 'kimi'] as const
  const local = selectRosterProviders(
    state,
    ownerUsageSettings(state, null, false),
    [...items],
    [...detected]
  )
  const paired = selectRosterProviders(
    state,
    ownerUsageSettings(state, null, true),
    [...items],
    null
  )
  for (const providers of [local, paired]) {
    expect(providers.map((p) => p.provider)).toEqual(['claude', 'codex', 'gemini', 'kimi'])
    const gemini = hostUsageRows(providers, {}).find((row) => row.key === 'gemini')
    expect([gemini?.limits.session?.usedPercent, gemini?.accountId, gemini?.inactive]).toEqual([
      30,
      null,
      false
    ])
  }
  expect(
    selectRosterProviders(state, {}, [...items], ['claude', 'codex', 'kimi']).map((p) => p.provider)
  ).not.toContain('gemini')
  expect(
    selectRosterProviders(state, {}, ['claude', 'codex', 'kimi'], null).map((p) => p.provider)
  ).not.toContain('gemini')
})
