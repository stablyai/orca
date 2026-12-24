import { expect, it } from 'vitest'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { limitProjector, type LimitScope, type LimitUsage } from './terminal-limit-eligibility'

const spent: ProviderRateLimits = {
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

function projectAccounts(accounts: AntigravityAccountUsage[], host: () => string | null) {
  const usage: LimitUsage = {
    cachedAccountUsage: () => new Map(),
    cachedUsageRevision: () => 0,
    onStateChange: () => () => {},
    onUsageChange: () => () => {},
    cachedAntigravityAccounts: () => accounts
  }
  const antigravity: Record<string, number> = {}
  const settings = { accountCooldowns: { antigravity } }
  const adapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () => 0,
    idle: () => true,
    stateKey: () => '',
    switch: async () => ({ stopped: 'person_or_newer_work' }),
    targetHold: switchTargetHold(
      'antigravity',
      () => settings,
      () => usage
    ),
    terminal: {
      agents: ['antigravity'],
      resumes: true,
      panes: async () => [],
      paneAccount: () => null,
      hostAccount: host
    }
  }
  return {
    antigravity,
    project: (scope: LimitScope, now: number) =>
      limitProjector(settings, usage, now)(scope, adapter)
  }
}

it.each(['gemini', 'all'] as const)(
  'waits for both Antigravity vetoes in the %s scope',
  (scope) => {
    const { antigravity, project } = projectAccounts(
      [{ accountId: 'b', active: false, email: null, rateLimits: spent }],
      () => null
    )
    antigravity['b:gemini'] = 100
    const before = project(scope, 99)
    expect(before.next).toBe(200)
    expect(project(scope, 100)).toEqual(before)
    antigravity['unknown:gemini'] = 110
    expect(project(scope, 100).next).toBe(110)
    expect(project(scope, 109).tuple).toContain('unknown')
    expect(project(scope, 110)).toEqual(before)
  }
)

it.each(['gemini', 'all'] as const)(
  'includes the former Antigravity host while the %s roster still marks it selected',
  (scope) => {
    const prior: AntigravityAccountUsage = {
      accountId: 'prior',
      selected: true,
      active: true,
      email: null,
      rateLimits: null
    }
    const current: AntigravityAccountUsage = {
      accountId: 'current',
      selected: false,
      active: false,
      email: null,
      rateLimits: null
    }
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'current',
      accounts: [
        { id: 'prior', email: null },
        { id: 'current', email: null }
      ]
    })
    try {
      const { antigravity, project } = projectAccounts([prior, current], AGY_HOST_SELECTION.current)
      antigravity['prior:gemini'] = 100
      const cooling = project(scope, 99)
      expect(cooling.next).toBe(100)
      const open = project(scope, 100)
      expect(open.next).toBe(Infinity)
      expect(open.tuple).not.toEqual(cooling.tuple)

      prior.rateLimits = spent
      const overlap = project(scope, 99)
      expect(overlap.next).toBe(200)
      expect(project(scope, 100)).toEqual(overlap)
      prior.selected = false
      current.selected = true
      expect(project(scope, 100)).toEqual(overlap)
      expect(project(scope, 200)).toEqual(open)
    } finally {
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    }
  }
)
