import { expect, it } from 'vitest'
import { decodeZcodeResetResult } from './zcode-reset-credit'
import { ConsumeZcodeResetCreditParams } from '../../../src/shared/rpc-contract/accounts/accounts-params'

it('rejects unbound reset mutations and keeps the confirmation scope through decoding', () => {
  const scope = 'v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  expect(ConsumeZcodeResetCreditParams.safeParse({ resetType: 'FIVE_HOUR' }).success).toBe(false)
  expect(
    ConsumeZcodeResetCreditParams.safeParse({ resetType: 'WEEK', expectedScope: '' }).success
  ).toBe(false)
  expect(ConsumeZcodeResetCreditParams.parse({ resetType: 'WEEK', expectedScope: scope })).toEqual({
    resetType: 'WEEK',
    expectedScope: scope
  })
  const snapshot = {
    claude: { accounts: [], activeAccountId: null },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: null,
      codex: null,
      zcode: {
        provider: 'zcode',
        session: null,
        weekly: null,
        rateLimitResetCredits: { availableCount: 1, confirmationScope: scope },
        updatedAt: 1,
        error: null,
        status: 'ok'
      },
      claudeTarget: { runtime: 'host', wslDistro: null },
      codexTarget: { runtime: 'host', wslDistro: null },
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  }
  expect(decodeZcodeResetResult({ snapshot }).rateLimits.zcode?.rateLimitResetCredits).toEqual({
    availableCount: 1,
    confirmationScope: scope
  })
  expect(() => decodeZcodeResetResult({ used: true })).toThrow('Invalid reset response from host')
  expect(() => decodeZcodeResetResult({ snapshot: null })).toThrow()
})
