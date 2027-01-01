import { afterEach, expect, it, vi } from 'vitest'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type * as recoveryHistory from './account-recovery-history'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'

vi.mock('../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: async () => {
    throw new Error('offline')
  }
}))
const homeCheck = vi.hoisted((): { during?: () => void } => ({}))
vi.mock('./account-recovery-history', async (original) => {
  const actual = await original<typeof recoveryHistory>()
  return {
    ...actual,
    hasClaudeNonSubscriptionSettingsEnv: (path: string) => {
      homeCheck.during?.()
      return actual.hasClaudeNonSubscriptionSettingsEnv(path)
    }
  }
})

let open: Awaited<ReturnType<typeof createRenewalRig>> | undefined
afterEach(() => open?.dispose())

it('records no cooldown for an account signed in again while its refused plan is handled', async () => {
  const t = (open = await createRenewalRig('claude', ['a', 'b', 'c'], 'a', {}))
  await t.stop(SESSION, NOW + 3 * HOUR, NOW)
  t.enable()
  await t.sweep()
  await eventually(() => expect(t.sends()).toBe(1))
  await t.acceptLast(SESSION)
  t.setClock(NOW + 5000)
  await t.stop(SESSION, 'no-plan', NOW + 4000, false, 'second', true)
  const signIn = vi.fn(() =>
    t.updateSettings({
      claudeManagedAccounts: t
        .settings()
        .claudeManagedAccounts.map((account) =>
          account.id === 'b' ? { ...account, lastAuthenticatedAt: NOW + 4500 } : account
        )
    })
  )
  homeCheck.during = signIn
  await t.sweep()
  expect(signIn).toHaveBeenCalled()
  expect(t.moves).toEqual(['b'])
  expect(t.marks()).not.toHaveProperty('v1:m:b:all')
})
