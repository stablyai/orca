import { expect, it, vi } from 'vitest'
import { selectManagedAccountRpc } from './manual-account-switch-rpc'

it('stages manual switch handling behind manualSwitchMode and leaves legacy calls unchanged', async () => {
  const handleCommittedSelection = vi.fn(async () => ({
    decision: 'keep' as const,
    provider: 'claude' as const,
    generation: 'claude:1',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    counts: { chats: 1, terminals: 0, workers: 0 },
    blocked: [],
    limitedMoved: 0,
    keptCount: 1
  }))
  const selectClaudeAccount = vi.fn(
    async (_accountId: string | null, _options?: Record<string, unknown>) => ({
      activeAccountId: 'acct-b',
      accounts: [{ id: 'acct-b', email: 'b@example.test' }]
    })
  )
  const getAccountsSnapshot = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
  const ctx = {
    clientKind: 'cli',
    runtime: {
      getAccountsSnapshot,
      requireStore: () => ({ getSettings: () => ({ activeClaudeManagedAccountId: 'acct-a' }) }),
      selectClaudeAccount,
      getManualAccountSwitchHandler: () => ({ handleCommittedSelection })
    }
  } as never

  await selectManagedAccountRpc('claude', undefined, ctx, () => selectClaudeAccount('acct-b', {}))
  expect(handleCommittedSelection).not.toHaveBeenCalled()
  expect(selectClaudeAccount).toHaveBeenCalledWith('acct-b', {})

  const staged = await selectManagedAccountRpc('claude', 'cli', ctx, () =>
    selectClaudeAccount('acct-b', { movesRunningSessions: true })
  )
  expect(getAccountsSnapshot).not.toHaveBeenCalled()
  expect(handleCommittedSelection).toHaveBeenCalledTimes(1)
  expect(staged).toMatchObject({ manualSwitch: { keptCount: 1 } })
})
