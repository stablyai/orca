import { UseClaudeResetGrantParams } from '#shared/rpc-contract/accounts/accounts-params'
import type { ClaudeRateLimitResetResult } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { defineMethod, notShared } from '../../core'

/** Older clients still call this; Claude resets are used on Claude's own page. */
export const CLAUDE_RESET_GRANT_METHOD = defineMethod({
  name: 'accounts.useClaudeResetGrant',
  ...notShared('accounts-admin'),
  callers: { phone: 'paired-desktop', teammate: 'refused' },
  params: UseClaudeResetGrantParams,
  handler: async (): Promise<ClaudeRateLimitResetResult> => ({ outcome: 'unavailable' })
})
