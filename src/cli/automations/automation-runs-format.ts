import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'

import { formatAutomationRuns } from './automation-format'

export function formatAutomationRunsPage(
  result: { runs: AutomationRun[]; nextCursor: string | null },
  active: { automationId?: string; limit?: number } = {}
): string {
  const runs = formatAutomationRuns(result)

  if (!result.nextCursor) {
    return runs
  }
  const flags = [
    ...(active.automationId ? [`--id ${quoteCliCommandArgument(active.automationId)}`] : []),
    ...(active.limit === undefined ? [] : [`--limit ${active.limit}`]),
    `--cursor ${result.nextCursor}`
  ]
  return `${runs}\n\nNext page: ${flags.join(' ')}`
}
