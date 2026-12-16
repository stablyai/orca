import { expect, it } from 'vitest'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { limitProjector, type LimitUsage } from './terminal-limit-eligibility'

it.each(['gemini', 'all'] as const)(
  'waits for both Antigravity vetoes in the %s scope',
  (scope) => {
    const adapter: AutomaticSwitchAdapter = {
      provider: 'antigravity',
      label: 'Antigravity',
      after: () => 0,
      idle: () => true,
      stateKey: () => '',
      switch: async () => undefined
    }
    const usage: LimitUsage = {
      cachedAccountUsage: () => new Map(),
      cachedUsageRevision: () => 0,
      onStateChange: () => () => {},
      onUsageChange: () => () => {},
      cachedAntigravityAccounts: () => [
        {
          accountId: 'b',
          active: false,
          email: null,
          rateLimits: {
            provider: 'antigravity',
            status: 'ok',
            error: null,
            updatedAt: 0,
            session: null,
            weekly: null,
            buckets: [
              {
                id: 'gemini-pro',
                name: 'Gemini Pro',
                usedPercent: 100,
                resetsAt: 200,
                group: 'Gemini',
                windowMinutes: 300,
                resetDescription: null
              }
            ]
          }
        }
      ]
    }
    const antigravity: Record<string, number> = { 'b:gemini': 100 }
    const project = (now: number) =>
      limitProjector({ accountCooldowns: { antigravity } }, usage, now)(scope, adapter)
    const before = project(99)
    expect(before.next).toBe(200)
    expect(project(100)).toEqual(before)
    antigravity['unknown:gemini'] = 110
    expect(project(100).next).toBe(110)
    expect(project(109).tuple).toContain('unknown')
    expect(project(110)).toEqual(before)
  }
)
