import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { it, expect, vi } from 'vitest'
import * as destinations from '../../../shared/agent-accounts/switch-destination'
import * as identities from '../../claude-accounts/sign-in/claude-account-folder'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { withClaudeAccounts } from './next-account-resolution.test-fixture'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit,
  type AutomaticAccountSwitchCut
} from './automatic-account-switch'

// #70097 read every login and rebuilt the usage index for every late source.
it.each([
  [5, 6],
  [50, 51]
])('shares roster evidence across %i late sources', async (count, expected) => {
  const now = 1_800_000_000_000
  const sources = Array.from({ length: count }, (_, i) => String(i))
  const ids = [...sources, 'target']
  await withClaudeAccounts(ids, ids, async ({ settings, homeOf }) => {
    settings.automaticAccountSwitching = true
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'target', wsl: {} }
    settings.accountCooldowns = { claude: { target: now + 60000 } }
    const cuts = sources.map((id): AutomaticAccountSwitchCut => {
      const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: homeOf(id) }
      return {
        id,
        home,
        launchedAccountId: id,
        sourceProof: { kind: 'managed', accountId: id },
        blockedFollowTarget: 'target',
        record: agentSessionRecordFixture({ sessionId: id, provider: 'claude', accountHome: home }),
        cut: { chain: 0, fence: 1, turnItemId: id, turnEndedAt: now - 1, resetsAt: now + 60000 }
      }
    })
    const visits = vi.spyOn(destinations, 'switchDestinationBlock')
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const read = vi.spyOn(identities, 'readClaudeFolderLoginAsync')
    const cachedAccountUsage = vi.fn(() =>
      indexAccountUsageObservations<ProviderRateLimits>(null, [])
    )
    try {
      const result = await switchAccountAfterLimit(
        { provider: 'claude', cuts, isCurrent: () => true, commitAtCut: (_, run) => run() },
        {
          lane: MANAGED_ACCOUNT_LANES.claude,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits: { cachedAccountUsage },
          launchEnv: () => ({}),
          launchHome: async () => null,
          transcript: async () => undefined,
          deferChatHistory: true,
          canPrepare: () => true,
          now: () => now,
          select: async () => undefined
        }
      )
      expect(result && 'reasons' in result && result.reasons.map((r) => r.reason)).toEqual(
        sources.map(() => 'all-cooling-down')
      )
      // Source attribution uses its own empty pause set before the chooser visits the roster.
      const passes = Map.groupBy(visits.mock.calls, ([, paused]) => paused)
      expect([...passes.values()].map((pass) => pass.length)).toEqual([count, expected])
      expect(warnings).toHaveBeenCalledTimes(0)
      expect(read).toHaveBeenCalledTimes(expected)
      expect(cachedAccountUsage).toHaveBeenCalledTimes(1)
    } finally {
      visits.mockRestore()
      warnings.mockRestore()
      read.mockRestore()
    }
  })
})
