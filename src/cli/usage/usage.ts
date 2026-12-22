import type { CommandHandler } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { printResult } from '../output/command-result-output'
import type { RateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatUsageReport } from './usage-format'
import { buildUsageReport } from './usage-report'

type UsageAccountsSnapshot = {
  /** Older hosts omit the usage readings from accounts.list. */
  rateLimits?: RateLimitState
}

export const USAGE_HANDLERS: Record<string, CommandHandler> = {
  usage: async ({ client, flags, json }) => {
    rejectRemoteSelectionFlags(
      flags,
      '`orca usage`. Run it on the host whose usage you want to see.'
    )
    // The same reading `orca account list --json` returns: stale windows refresh within throttles.
    const response = await client.call<UsageAccountsSnapshot>('accounts.list', {
      refreshUsage: false,
      refreshStaleUsage: true
    })
    const now = Date.now()
    const state = response.result.rateLimits
    const result = state
      ? buildUsageReport(state, now)
      : { generatedAt: new Date(now).toISOString(), providers: [] }
    printResult({ ...response, result }, json, formatUsageReport)
  }
}
