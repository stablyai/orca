import { UseClaudeResetGrantParams } from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { defineMethod, notShared } from '../../core'

export const CLAUDE_RESET_GRANT_METHOD = defineMethod({
  name: 'accounts.useClaudeResetGrant',
  ...notShared('accounts-admin'),
  callers: { phone: 'paired-desktop', teammate: 'refused' },
  params: UseClaudeResetGrantParams,
  handler: async (params, { runtime }) =>
    runtime.requireUsageRateLimits().useClaudeResetGrant(params)
})
