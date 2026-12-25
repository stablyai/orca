import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import * as history from './account-recovery-history'
import { AutomaticSwitchLimitReachedDeduper } from '../../telemetry/automatic-account-switch-limit-telemetry'
import { track } from '../../telemetry/client'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { cutCooldownResetAt } from '../../../shared/settings/host-owned-settings'
import { launchedAgentSessionAccount } from '../../runtime/agent-session/ownership/agent-session-owner-proof'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  automaticSwitchCutIdentity,
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from './automatic-account-switch'
import { filterManagedSwitchCuts } from './automatic-switch-onward-cuts'
import type { AutomaticAccountSwitchCut, AutomaticSwitchStop } from './automatic-switch-adapter'

const NOW = 1_800_000_000_000
const home = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/limited/home' }

function claudeLimitCut(): AutomaticAccountSwitchCut {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the launch reads matter here.
  const record = { accountHome: home, providerHandleChain: [{}] } as unknown as AgentSessionRecord
  const launchedAccount = launchedAgentSessionAccount(record, {
    fence: 10,
    launchAccount: {
      kind: 'fresh',
      route: 'managed',
      accountHome: home,
      accountAcquisition: {
        generation: 'gen-1',
        recipe: { route: 'managed', accountId: 'limited', home: home.path }
      }
    }
  })
  const launch = usageLimitCutLaunch({ provider: 'claude', launchedAccount }, 10)
  return {
    id: 'chat',
    cut: { turnItemId: 'turn', chain: 0, fence: 10, resetsAt: NOW + 86_400_000, turnEndedAt: NOW },
    home: launch.home ?? home,
    ...(launch.accountId !== undefined ? { launchedAccountId: launch.accountId } : {})
  }
}

const pendingWhileSelected = (selected: string) =>
  filterManagedSwitchCuts(
    [claudeLimitCut()],
    0,
    NOW + 1_000,
    selected,
    2,
    new Set(),
    (c) => automaticSwitchCutIdentity(c.id, c.cut),
    cutCooldownResetAt,
    () => true
  ).pending

it('charges a Claude limit only to the saved account its launch ran on', () => {
  // The person already moved the host to a healthy account: the late limit is not its own.
  expect(pendingWhileSelected('healthy')).toEqual([])
  expect(pendingWhileSelected('limited')).toHaveLength(1)
})

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

it('distinguishes a timed out settings read from confirmed external billing on one Claude home', async () => {
  const settings = { ...getDefaultSettings('/fixture'), automaticAccountSwitching: true }
  const { cut } = claudeLimitCut()
  const cuts = [
    { id: 'first', home, cut },
    { id: 'other', home: { ...home, path: '/other' }, cut }
  ]
  const read = vi.spyOn(history, 'hasClaudeNonSubscriptionSettingsEnv')
  vi.useFakeTimers()
  try {
    for (const timeout of [false, true]) {
      read.mockImplementation((path) =>
        timeout && path === home.path
          ? new Promise<boolean>(() => {})
          : Promise.resolve(path === home.path)
      )
      let stopped: AutomaticSwitchStop | undefined
      const pending = switchAccountAfterLimit(
        {
          provider: 'claude',
          cuts,
          isCurrent: () => true,
          commitAtCut: async (_, run) => run(),
          stop: (reason) => {
            stopped = reason
          }
        },
        {
          lane: MANAGED_ACCOUNT_LANES.claude,
          settings: () => settings,
          saveState: () => {},
          rateLimits: null,
          launchEnv: () => ({}),
          launchHome: async () => home,
          hostLaunchHome: async () => home,
          transcript: async () => undefined,
          canPrepare: () => true,
          select: () => undefined,
          now: () => NOW
        }
      )
      await vi.runAllTimersAsync()
      expect(await pending).toBeUndefined()
      const limits = new AutomaticSwitchLimitReachedDeduper()
      const report = limits.batch(undefined, stopped, false, () => NOW)
      vi.mocked(track).mockClear()
      for (const c of cuts) {
        limits.emitOnce(`chat:${c.id}:turn`, {
          provider: 'claude',
          surface: 'chat',
          runtime: 'local',
          switchingOn: () => true
        })
        report(c, false, c.id)
      }
      const attempts = vi
        .mocked(track)
        .mock.calls.filter(([event]) => event === 'automatic_account_switch_attempt')
      expect
        .soft(attempts.map(([, props]) => props))
        .toMatchObject([
          { reason: timeout ? 'timeout' : 'external_login' },
          { reason: timeout ? 'timeout' : 'source_unknown' }
        ])
    }
  } finally {
    read.mockRestore()
    vi.useRealTimers()
  }
})
