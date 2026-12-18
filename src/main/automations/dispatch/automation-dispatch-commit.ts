import type { AutomationUsageClient } from '../../../shared/backend/backend-service-contract'
import {
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { Store } from '../../persistence/loading-store/store'
import type { AutomationRunCompletionWatcher } from '../observation/run-completion-watcher'
import { writeAutomationRunUsage } from '../run-history/run-usage-collection'
import type { AutomationRunWriter } from '../run-history/run-writer'
import { clearAutomationDispatchTokens } from '../ownership/dispatch-tokens'

/** Commits a dispatch result and settles what follows it: tokens, the completion watch, and usage. */
export async function commitAutomationDispatchResult(
  result: AutomationDispatchResult,
  ctx: {
    store: Store
    runs: AutomationRunWriter
    completionWatcher: AutomationRunCompletionWatcher | null
    claudeUsage: AutomationUsageClient | null
    codexUsage: AutomationUsageClient | null
  },
  onAccepted?: (run: AutomationRun) => void
): Promise<AutomationRun> {
  const { run, committed } = await ctx.runs.commitRun(result, onAccepted)
  if (!committed) {
    return run
  }
  clearAutomationDispatchTokens(run.automationId, run.id)
  if (!isFinalAutomationRunStatus(run.status)) {
    if (run.status === 'dispatched') {
      ctx.completionWatcher?.watch(run)
    }
    return run
  }
  ctx.completionWatcher?.forget(run.id)
  // Duplicate completion effects must not recalculate usage with a later attribution window.
  if (run.usage) {
    return run
  }
  return await writeAutomationRunUsage({
    store: ctx.store,
    runs: ctx.runs,
    run,
    claudeUsage: ctx.claudeUsage,
    codexUsage: ctx.codexUsage
  })
}
