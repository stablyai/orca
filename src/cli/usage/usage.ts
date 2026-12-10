import type { CommandHandler } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { printResult } from '../output/command-result-output'
import type { RateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { buildUsageReport, formatUsageReport } from './usage-report'

export const USAGE_HANDLERS: Record<string, CommandHandler> = {
  usage: async ({ client, flags, json }) => {
    rejectRemoteSelectionFlags(
      flags,
      '`orca usage`. Run it on the host whose usage you want to see.'
    )
    // Refresh stale windows within provider throttles; a forced refresh would bypass Retry-After.
    const response = await client.call<{ rateLimits: RateLimitState }>('accounts.list', {
      refreshUsage: false,
      refreshStaleUsage: true
    })
    const report = buildUsageReport(response.result.rateLimits, Date.now())
    printResult({ ...response, result: report }, json, formatUsageReport)
  }
}
