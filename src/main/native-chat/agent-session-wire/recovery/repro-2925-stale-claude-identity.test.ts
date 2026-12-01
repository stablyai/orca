// REPRO ONLY (item 2925): not for merge. Shows Orca keys a Claude child's account by its home alone.
import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { LegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { retireOutgrownStructuredAgentSessionChild } from './structured-agent-session-outgrown-child'

const SELECTED: LegacyAgentSessionAccountHome = {
  variable: 'CLAUDE_CONFIG_DIR',
  path: '/profiles/selected/home'
}
const ENDED = 1_796_076_750_563 // 14:12:30 PT, the screenshot's failed turn
const WEEKLY_RESET = 1_796_464_800_000 // Sat Dec 5 02:00 PT, from the CLI's own limit line
const CUT = {
  turnItemId: 'turn-1',
  turnEndedAt: ENDED,
  resetsAt: WEEKLY_RESET,
  fence: 46,
  chain: 0
}

const room: ProviderRateLimits = {
  provider: 'claude',
  session: {
    usedPercent: 39,
    resetsAt: ENDED + 3_600_000,
    windowMinutes: 300,
    resetDescription: null
  },
  weekly: {
    usedPercent: 39,
    resetsAt: WEEKLY_RESET,
    windowMinutes: 10_080,
    resetDescription: null
  },
  updatedAt: ENDED + 30_000,
  error: null,
  status: 'ok'
}

it('a cut on the selected home never moves or releases, though that home reads room', async () => {
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'claude',
        location: { wslDistro: null },
        // The receipt names the selected home; the running CLI is authenticated as another account.
        launchedAccount: { fence: 46, accountHome: SELECTED },
        lease: { runtimeFence: 47 }
      })
    },
    launchAccountHome: async () => SELECTED,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: SELECTED.path,
        account: { key: SELECTED.path, read: () => room, refresh: () => true }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  const now = ENDED + 60_000
  await holds.attribute('chat', host, CUT, now)
  const cut = holds.withSwitchReset('chat', CUT)
  expect(cut.resetsAt).toBe(WEEKLY_RESET)
  expect(holds.verdict('chat', cut, now).resetsAt).toBe(WEEKLY_RESET)
  expect(holds.ready('chat', cut, now)).toBe(false)
})

it('the pre-send check keeps a Claude child whose home matches, whatever account it holds', async () => {
  const stopAgent = vi.fn(async () => {})
  const child = { phase: 'ready', fence: 46, accountHome: SELECTED, permissionMode: 'full-access' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement reads only these fields
  const session = {
    child,
    operationalRevision: 1,
    journal: {
      reads: { outgrownChild: async () => ({ signedOut: false, nextMessage: null }) },
      cursor: () => null,
      physicalCursor: () => null
    }
  } as unknown as Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]
  await retireOutgrownStructuredAgentSessionChild('chat', session, {
    work: {
      currentWork: async () => null,
      childWork: () => []
    } as unknown as Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2]['work'],
    launchPermission: async () => 'full-access',
    launchAccountHome: async () => SELECTED,
    // Claude's adapter has no launchAccountKey: an identity change inside one home is invisible.
    launchAccountKey: () => null,
    stopAgent,
    logger: { warn: () => {} } as unknown as Parameters<
      typeof retireOutgrownStructuredAgentSessionChild
    >[2]['logger']
  })
  expect(stopAgent).not.toHaveBeenCalled()
})
