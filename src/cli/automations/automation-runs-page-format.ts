import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { formatAutomationRuns } from './automation-format'

export function formatAutomationRunsPage(
  result: { runs: AutomationRun[]; nextCursor: string | null },
  automationId: string | undefined,
  limit: number
): string {
  const runs = formatAutomationRuns(result)
  if (!result.nextCursor) {
    return runs
  }
  const nextPageFlags = [
    ...(automationId ? ['--id', quoteCliCommandArgument(automationId)] : []),
    '--limit',
    String(limit),
    '--cursor',
    quoteCliCommandArgument(result.nextCursor)
  ]
  return `${runs}\n\nNext page: ${nextPageFlags.join(' ')}`
}
