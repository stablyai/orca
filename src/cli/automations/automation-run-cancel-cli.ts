import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { AutomationShowPayload } from './automation-format'
import { formatAutomationRuns } from './automation-runs-format'

const runMutation =
  (method: 'automation.cancelRun' | 'automation.redeliverRun'): CommandHandler =>
  async ({ flags, client, json }) => {
    const automationId = getRequiredStringFlag(flags, 'id')
    const runId = getRequiredStringFlag(flags, 'run')
    // The owner fences the mutation as it fences other changes; older hosts omit it.
    const shown = await client.call<AutomationShowPayload>('automation.show', { id: automationId })
    const expectedOwner = shown.result.owner
    const result = await client.call<{ run: AutomationRun }>(method, {
      automationId,
      runId,
      ...(expectedOwner ? { expectedOwner } : {}),
      ...(method === 'automation.redeliverRun' && flags.get('confirm-unknown') === true
        ? { confirmUnknown: true }
        : {})
    })
    printResult(result, json, (value) => formatAutomationRuns({ runs: [value.run] }))
  }

export const AUTOMATION_RUN_CANCEL_HANDLERS: Record<string, CommandHandler> = {
  'automations cancel-run': runMutation('automation.cancelRun'),
  'automations redeliver-run': runMutation('automation.redeliverRun')
}
