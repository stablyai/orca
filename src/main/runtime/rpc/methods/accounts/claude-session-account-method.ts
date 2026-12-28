import { ClaudeSessionAccountParams } from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { defineMethod, notShared } from '../../core'

export const CLAUDE_SESSION_ACCOUNT_METHOD = defineMethod({
  name: 'accounts.claudeSessionAccount',
  ...notShared('accounts-admin'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: ClaudeSessionAccountParams,
  handler: async (params, { runtime }) =>
    runtime.parts.usageLimits.claudeSessionMoves.describe(params.paneKey)
})
