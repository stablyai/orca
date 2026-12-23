import { expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { cutCooldownResetAt } from '../../../shared/settings/host-owned-settings'
import { launchedAgentSessionAccount } from '../../runtime/agent-session/ownership/agent-session-owner-proof'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from './automatic-account-switch'
import { filterManagedSwitchCuts } from './automatic-switch-onward-cuts'
import type { AutomaticAccountSwitchCut } from './automatic-switch-adapter'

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
