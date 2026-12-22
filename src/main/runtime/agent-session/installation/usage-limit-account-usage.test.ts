import { describe, expect, it } from 'vitest'
import { switchTargetHold } from './switch-target-hold'
import {
  continuesAfterUsageLimit,
  lowerSwitchFloorForCut
} from '../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import {
  cancelAgentSessionUsageLimitContinue,
  clearAgentSessionUsageLimitContinue
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { structuredStatusSummariesEqual } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-status-summary-equality'
import {
  earliestOtherCoolingDownAccountResetAt,
  usageLimitAutoContinueSwitchDeps
} from './usage-limit-account-usage'

const NOW = 1_700_000_000_000

describe('continuesAfterUsageLimit', () => {
  it('continues when either auto-continue or automatic account switching is on', () => {
    expect(continuesAfterUsageLimit(undefined)).toBe(false)
    expect(continuesAfterUsageLimit(null)).toBe(false)
    expect(
      continuesAfterUsageLimit({
        nativeChatAutoContinueAfterUsageLimit: false,
        automaticAccountSwitching: false
      })
    ).toBe(false)
    expect(
      continuesAfterUsageLimit({
        nativeChatAutoContinueAfterUsageLimit: true,
        automaticAccountSwitching: false
      })
    ).toBe(true)
    expect(
      continuesAfterUsageLimit({
        nativeChatAutoContinueAfterUsageLimit: false,
        automaticAccountSwitching: true
      })
    ).toBe(true)
    expect(
      continuesAfterUsageLimit({
        nativeChatAutoContinueAfterUsageLimit: true,
        automaticAccountSwitching: true
      })
    ).toBe(true)
  })
})

describe('earliestOtherCoolingDownAccountResetAt', () => {
  const claudeAccounts: ClaudeManagedAccount[] = [
    {
      id: 'acct-1',
      email: 'personal@example.test',
      managedAuthPath: '/tmp/a1',
      authMethod: 'subscription-oauth',
      createdAt: NOW,
      updatedAt: NOW,
      lastAuthenticatedAt: NOW
    },
    {
      id: 'acct-2',
      email: 'work@example.test',
      managedAuthPath: '/tmp/a2',
      authMethod: 'subscription-oauth',
      createdAt: NOW,
      updatedAt: NOW,
      lastAuthenticatedAt: NOW
    },
    {
      id: 'acct-3',
      email: 'team@example.test',
      managedAuthPath: '/tmp/a3',
      authMethod: 'subscription-oauth',
      createdAt: NOW,
      updatedAt: NOW,
      lastAuthenticatedAt: NOW
    }
  ]

  it('returns the earliest other cooldown end only when switching is on and all other accounts are cooling down', () => {
    expect(
      earliestOtherCoolingDownAccountResetAt(
        'claude',
        {
          automaticAccountSwitching: true,
          activeClaudeManagedAccountId: 'acct-1',
          claudeManagedAccounts: claudeAccounts,
          accountCooldowns: {
            claude: {
              'acct-1': NOW + 3_600_000,
              'acct-2': NOW + 1_200_000,
              'acct-3': NOW + 2_400_000
            }
          }
        },
        NOW
      )
    ).toBe(NOW + 1_200_000)

    // Another non-paused account is not cooling down -> undefined.
    expect(
      earliestOtherCoolingDownAccountResetAt(
        'claude',
        {
          automaticAccountSwitching: true,
          activeClaudeManagedAccountId: 'acct-1',
          claudeManagedAccounts: claudeAccounts,
          accountCooldowns: {
            claude: {
              'acct-2': NOW + 1_200_000
            }
          }
        },
        NOW
      )
    ).toBeUndefined()

    // Switching off -> undefined.
    expect(
      earliestOtherCoolingDownAccountResetAt(
        'claude',
        {
          automaticAccountSwitching: false,
          activeClaudeManagedAccountId: 'acct-1',
          claudeManagedAccounts: claudeAccounts,
          accountCooldowns: {
            claude: {
              'acct-2': NOW + 1_200_000,
              'acct-3': NOW + 2_400_000
            }
          }
        },
        NOW
      )
    ).toBeUndefined()

    // Paused accounts are ignored when determining if all switchable accounts are out.
    expect(
      earliestOtherCoolingDownAccountResetAt(
        'claude',
        {
          automaticAccountSwitching: true,
          activeClaudeManagedAccountId: 'acct-1',
          claudeManagedAccounts: claudeAccounts,
          pausedAccounts: { claude: ['acct-3'] },
          accountCooldowns: {
            claude: {
              'acct-2': NOW + 1_800_000
            }
          }
        },
        NOW
      )
    ).toBe(NOW + 1_800_000)
    // Antigravity cooldowns match the chat's model quota group, not unrelated families.
    const agyRateLimits = {
      cachedAccountUsage: () => new Map(),
      cachedAntigravityAccounts: () => [
        {
          accountId: 'ag-1',
          email: 'a@example.test',
          active: true,
          selected: true,
          rateLimits: null
        },
        {
          accountId: 'ag-2',
          email: 'b@example.test',
          active: false,
          selected: false,
          rateLimits: null
        }
      ]
    }
    expect(
      earliestOtherCoolingDownAccountResetAt(
        'antigravity',
        {
          automaticAccountSwitching: true,
          accountCooldowns: { antigravity: { 'ag-2:gemini': NOW + 900_000 } }
        },
        NOW,
        agyRateLimits,
        'anthropic/claude-sonnet-4'
      )
    ).toBeUndefined()
    expect(
      earliestOtherCoolingDownAccountResetAt(
        'antigravity',
        {
          automaticAccountSwitching: true,
          accountCooldowns: { antigravity: { 'ag-2:3p': NOW + 900_000 } }
        },
        NOW,
        agyRateLimits,
        'anthropic/claude-sonnet-4'
      )
    ).toBe(NOW + 900_000)
  })
})

describe('clearAgentSessionUsageLimitContinue', () => {
  it('clears a matching cancel (including switched cuts whose resetsAt shifted) and leaves other turns untouched', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture only exercises usageLimitContinueCancel on AgentSessionRecord.
    const base = { sessionId: 's1', updatedAt: 1 } as AgentSessionRecord
    const cut = { turnItemId: 'turn-1', resetsAt: NOW + 60_000 }
    const cancelled = cancelAgentSessionUsageLimitContinue(base, cut)
    expect(cancelled.usageLimitContinueCancel).toEqual(cut)

    const unchanged = clearAgentSessionUsageLimitContinue(cancelled, {
      turnItemId: 'turn-2',
      resetsAt: cut.resetsAt
    })
    expect(unchanged).toBe(cancelled)

    const rearmed = clearAgentSessionUsageLimitContinue(cancelled, cut)
    expect(rearmed.usageLimitContinueCancel).toBeUndefined()

    const rearmedSwitched = clearAgentSessionUsageLimitContinue(cancelled, {
      turnItemId: 'turn-1',
      resetsAt: NOW + 120_000
    })
    expect(rearmedSwitched.usageLimitContinueCancel).toBeUndefined()
  })
})

describe('structuredStatusSummariesEqual', () => {
  it('detects switchResetAt changes so projected switch times reach the renderer', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fixture exercising only usageLimitContinue equality.
    const base = {
      sessionId: 's1',
      usageLimitContinue: { turnItemId: 'turn-1', resetsAt: NOW + 3_600_000, state: 'scheduled' }
    } as AgentSessionStatusSummary
    const withSwitch: AgentSessionStatusSummary = {
      ...base,
      usageLimitContinue: {
        turnItemId: 'turn-1',
        resetsAt: NOW + 3_600_000,
        state: 'scheduled',
        switchResetAt: NOW + 1_200_000
      }
    }
    expect(structuredStatusSummariesEqual(base, withSwitch)).toBe(false)
    expect(structuredStatusSummariesEqual(withSwitch, { ...withSwitch })).toBe(true)
  })
})

describe('lowerSwitchFloorForCut', () => {
  it('lowers a floor stamped after the current cut when switching is re-enabled', () => {
    const turnEndedAt = NOW - 5_000
    expect(
      lowerSwitchFloorForCut(
        'claude',
        { automaticAccountSwitching: true, automaticAccountSwitchFloors: { claude: NOW } },
        turnEndedAt
      )
    ).toEqual({ claude: turnEndedAt - 1 })
    expect(
      lowerSwitchFloorForCut(
        'claude',
        { automaticAccountSwitching: false, automaticAccountSwitchFloors: { claude: NOW } },
        turnEndedAt
      )
    ).toBeUndefined()
  })
})

describe('usageLimitAutoContinueSwitchDeps', () => {
  it('reuses cached switch-reset projection across repeated reads until settings or usage revision changes', () => {
    let reads = 0
    let rev = 1
    let currentSettings: {
      automaticAccountSwitching: boolean
      activeClaudeManagedAccountId: string
      claudeManagedAccounts: ClaudeManagedAccount[]
      accountCooldowns: { claude: Record<string, number> }
    } = {
      automaticAccountSwitching: true,
      activeClaudeManagedAccountId: 'acct-1',
      claudeManagedAccounts: [
        {
          id: 'acct-1',
          email: 'a@example.test',
          managedAuthPath: '/tmp/a1',
          authMethod: 'subscription-oauth' as const,
          createdAt: NOW,
          updatedAt: NOW,
          lastAuthenticatedAt: NOW
        },
        {
          id: 'acct-2',
          email: 'b@example.test',
          managedAuthPath: '/tmp/a2',
          authMethod: 'subscription-oauth' as const,
          createdAt: NOW,
          updatedAt: NOW,
          lastAuthenticatedAt: NOW
        }
      ],
      accountCooldowns: { claude: { 'acct-2': NOW + 600_000 } }
    }
    const rl = {
      cachedAccountUsage: () => {
        reads += 1
        return new Map()
      },
      cachedAntigravityAccounts: () => [],
      cachedUsageRevision: () => rev
    }
    const deps = usageLimitAutoContinueSwitchDeps(
      () => currentSettings,
      () => rl
    )
    for (let i = 0; i < 100; i += 1) {
      expect(deps.earliestSwitchResetAt({ provider: 'claude' }, NOW)).toBe(NOW + 600_000)
    }
    expect(reads).toBe(1)

    rev = 2
    expect(deps.earliestSwitchResetAt({ provider: 'claude' }, NOW + 10_000)).toBe(NOW + 600_000)
    expect(reads).toBe(2)

    currentSettings = {
      ...currentSettings,
      accountCooldowns: { claude: { 'acct-2': NOW + 300_000 } }
    }
    expect(deps.earliestSwitchResetAt({ provider: 'claude' }, NOW + 10_000)).toBe(NOW + 300_000)
    expect(reads).toBe(3)

    // Reading-derived reset expires at reading.updatedAt + STALE_THRESHOLD_MS (30 min), not now + 30 min.
    currentSettings = { ...currentSettings, accountCooldowns: { claude: {} } }
    const readingUpdatedAt = NOW - 29 * 60_000
    const staleRl = {
      cachedAccountUsage: () =>
        new Map([
          [
            JSON.stringify(['acct-2', 'host']),
            {
              provider: 'claude' as const,
              status: 'ok' as const,
              updatedAt: readingUpdatedAt,
              session: {
                usedPercent: 100,
                resetsAt: NOW + 1_200_000,
                windowMinutes: 300,
                resetDescription: null
              },
              weekly: null,
              error: null
            }
          ]
        ]),
      cachedAntigravityAccounts: () => [],
      cachedUsageRevision: () => 1
    }
    const staleDeps = usageLimitAutoContinueSwitchDeps(
      () => currentSettings,
      () => staleRl
    )
    expect(staleDeps.earliestSwitchResetAt({ provider: 'claude' }, NOW)).toBe(NOW + 1_200_000)
    // 2 minutes later the reading is 31 minutes old (> STALE_THRESHOLD_MS), so cache expires and returns undefined.
    expect(staleDeps.earliestSwitchResetAt({ provider: 'claude' }, NOW + 120_000)).toBeUndefined()
  })
})

it('only holds a selected account for the affected quota group or all groups', () => {
  const until = NOW + 3_600_000
  const cooldowns: Record<string, number> = { 'a:gemini': until, 'b:3p': until }
  const reading = {
    provider: 'antigravity' as const,
    session: null,
    weekly: null,
    updatedAt: NOW,
    status: 'ok' as const,
    error: null,
    buckets: [
      {
        id: 'gemini-5h',
        name: 'Gemini',
        usedPercent: 100,
        windowMinutes: 300,
        resetDescription: null,
        resetsAt: until
      }
    ]
  }
  const accounts = [{ accountId: 'b', email: null, active: true, rateLimits: reading }]
  const hold = switchTargetHold(
    'antigravity',
    () => ({ accountCooldowns: { antigravity: cooldowns } }),
    () => ({
      cachedAccountUsage: () => new Map(),
      cachedAntigravityAccounts: () => accounts,
      cachedUsageRevision: () => 1
    })
  )
  expect(hold('b', 'gemini', NOW)).toBe(until)
  expect(hold('auth:oauth-business:b', 'gemini', NOW)).toBe(until)
  expect(hold('b', 'gemini', NOW + 31 * 60_000)).toBe(until)
  expect(hold('b', 'gemini', until)).toBeUndefined()
  expect(hold('b', 'all', NOW + 31 * 60_000)).toBe(until)
  cooldowns['b:all'] = until + 1
  expect(hold('b', 'gemini', NOW)).toBe(until + 1)
})
