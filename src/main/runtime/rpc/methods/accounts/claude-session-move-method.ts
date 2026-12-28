import { MoveClaudeSessionParams } from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { defineMethod, notShared } from '../../core'

export const CLAUDE_SESSION_MOVE_METHOD = defineMethod({
  name: 'accounts.moveClaudeSession',
  ...notShared('accounts-admin'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: MoveClaudeSessionParams,
  handler: async (params, { runtime }) => runtime.parts.usageLimits.claudeSessionMoves.move(params)
})
