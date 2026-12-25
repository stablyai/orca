import { expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { wslOwnerRateLimits } from './wsl-owner-rate-limits'

it('keeps the readings of saved accounts that are not selected in the distro', () => {
  const loading = (accountId: string) => ({
    accountId,
    rateLimits: null,
    updatedAt: 0,
    isFetching: true
  })
  const none = { kind: 'value', reading: null } as const
  const usage = wslOwnerRateLimits(
    createEmptyRateLimitState({
      inactiveClaudeAccounts: [loading('claude-2')],
      inactiveCodexAccounts: [loading('codex-2')]
    }),
    'Ubuntu',
    { claude: none, codex: none, antigravity: none },
    { ownerLabel: 'Ubuntu', notShown: '-' }
  )
  expect(usage.inactiveClaudeAccounts.map((account) => account.accountId)).toEqual(['claude-2'])
  expect(usage.inactiveCodexAccounts.map((account) => account.accountId)).toEqual(['codex-2'])
})
