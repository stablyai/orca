// A bot run whose queued prompt moved to a replacement Home Chat names that Chat, and nothing else.
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { replaceAutomationRunById } from '../loading-store/automation-state/automation-runs-change-tracker'
import type { AutomationRunOperations } from './automation-run-operations'

/** Null when the run is not a dispatched one still on `from`. */
export function moveAutomationRunChat(
  operations: Pick<AutomationRunOperations, 'state' | 'flush' | 'recordAutomationRunsDelta'>,
  runId: string,
  from: string,
  to: string
): AutomationRun | null {
  const prev = operations.state.automationRuns ?? []
  const run = prev.find((entry) => entry.id === runId)
  // A carry follows the replaced Home's close, so a chat run is already dispatched here.
  if (run?.status !== 'dispatched' || run.chatSessionId !== from) {
    return null
  }
  const updated: AutomationRun = { ...run, chatSessionId: to }
  const { nextRuns, delta } = replaceAutomationRunById(prev, runId, updated)
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, prev, nextRuns)
  operations.flush({ touchedAutomations: false })
  return updated
}
