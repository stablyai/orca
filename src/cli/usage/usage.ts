import type { CommandHandler } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { printResult } from '../output/command-result-output'
import { formatUsageReport } from './usage-format'
import { buildUsageReport } from './usage-report'

export const USAGE_HANDLERS: Record<string, CommandHandler> = {
  usage: async ({ client, flags, json }) => {
    rejectRemoteSelectionFlags(
      flags,
      '`orca usage`. Run it on the host whose usage you want to see.'
    )
    // Explicit flags are refused here; ambient selection is ignored in remote-selection-scope.ts.
    // The same reading `orca account list --json` returns, with stale refreshes that settle within its wait.
    const response = await client.call('accounts.list', {
      refreshUsage: false,
      refreshStaleUsage: true
    })
    const now = Date.now()
    // Older hosts omit the usage readings from accounts.list.
    const state = response.result.rateLimits
    const result = state
      ? buildUsageReport(state, now, response.result)
      : { generatedAt: new Date(now).toISOString(), providers: [] }
    printResult({ ...response, result }, json, formatUsageReport)
  }
}
