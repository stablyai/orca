import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import type { AutomaticAccountSwitchCut } from '../../../providers/accounts/automatic-account-switch'
import { switchUsageEvidence } from './usage-limit-account-usage'

it('reads at the selected account cut and skips network when its latest usage has room', async () => {
  const settings = getDefaultSettings('/fixture')
  const hostId = agentSessionRecordFixture({ sessionId: 'fixture' }).location.executionHostId
  const now = Date.now()
  const cut = (id: string, home: string, turnEndedAt: number): AutomaticAccountSwitchCut => ({
    id,
    record: agentSessionRecordFixture({ sessionId: id }),
    home: { variable: 'CLAUDE_CONFIG_DIR', path: `/fixture/${home}` },
    cut: { turnItemId: id, turnEndedAt, chain: 0, fence: 1 }
  })
  const cuts = [
    cut('previous', 'previous', now - 4),
    cut('recovered', 'selected', now - 3),
    cut('latest', 'selected', now - 1)
  ]
  settings.claudeManagedAccounts = ['prioritized', 'selected'].map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: now,
    lastAuthenticatedAt: now,
    updatedAt: now
  }))
  settings.activeClaudeManagedAccountId = 'selected'
  let reading: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    updatedAt: now - 2,
    error: null,
    session: {
      usedPercent: 25,
      resetsAt: now + 60_000,
      windowMinutes: 300,
      resetDescription: null
    },
    weekly: null,
    usageMetadata: { readingAccount: { accountId: 'selected', runtime: 'host', wslDistro: null } }
  }
  const requested: string[][] = []
  const checkedCuts: string[] = []
  const { refreshSwitchUsage } = switchUsageEvidence({
    settings: () => settings,
    store: {},
    accounts: {
      usageRateLimits: () => ({
        refreshSwitchUsage: async (_provider, ids) => {
          requested.push([...ids])
        },
        onSwitchUsageChanged: () => () => {}
      }),
      hostAccountSelection: () => ({ accountMutationIdle: () => true })
    },
    isAntigravityHost: () => false,
    resolveLaunchHome: async () => cuts[1].home,
    accountUsage: async () => ({
      scope: 'claude',
      account: { key: 'selected', read: () => reading, refresh: () => false }
    })
  })
  const run = () =>
    refreshSwitchUsage!(
      {
        provider: 'claude',
        hostId,
        cuts,
        isCurrent: () => true,
        commitAtCut: async (cut, read) => {
          checkedCuts.push(cut.id)
          return read()
        }
      },
      async (_cut, _current, read) => read(new AbortController().signal)
    )
  await run()
  expect(checkedCuts).toEqual(['latest'])
  expect(requested).toEqual([['prioritized']])

  reading = { ...reading, updatedAt: now }
  await run()
  expect(checkedCuts).toEqual(['latest'])
  expect(requested).toEqual([['prioritized']])
})
