import { randomUUID } from 'node:crypto'
import { onceRunAllowsRetryRow } from '../../../shared/automation-once'
import type {
  AutomationRun,
  AutomationRunStarter,
  AutomationRunTrigger
} from '../../../shared/automations/history/automation-run'
import { initialAutomationPrecheckState } from '../../../shared/automations/history/automation-run-lifecycle'
import type { Automation } from '../../../shared/automations/automation-definition'
import { runHasEvent, type AutomationRunEvent } from '../../../shared/automation-event-triggers'
import {
  nextAutomationRunNumber,
  pruneAutomationRuns
} from '../../../shared/automations/history/automation-run-retention'
import { foldOccurrence } from './automation-run-occurrence-folding'
import * as runTracker from '../loading-store/automation-state/automation-runs-change-tracker'
import type { AutomationRunOperations } from './automation-run-operations'

export function createAutomationRun(
  operations: AutomationRunOperations,
  automation: Automation,
  scheduledFor: number,
  trigger: AutomationRunTrigger = 'scheduled',
  event?: AutomationRunEvent,
  // Chosen ahead when something must name the run before it exists.
  id: string = randomUUID(),
  startedBy?: AutomationRunStarter
): AutomationRun {
  const existing = (operations.state.automationRuns ?? []).find(
    (run) =>
      run.automationId === automation.id &&
      run.trigger === trigger &&
      !(automation.once && onceRunAllowsRetryRow(run)) &&
      (trigger === 'event'
        ? event !== undefined && runHasEvent(run, event.key)
        : run.scheduledFor === scheduledFor)
  )
  if (existing) {
    return existing
  }
  const now = Date.now()
  // Retention prunes history, so derive the next ordinal from the newest survivor rather than count.
  const runNumber = nextAutomationRunNumber(
    (operations.state.automationRuns ?? []).filter((run) => run.automationId === automation.id)
  )
  const run: AutomationRun = {
    id,
    automationId: automation.id,
    runNumber,
    runContext: automation.runContext ?? null,
    sourceContext: automation.sourceContext ?? null,
    title: `${automation.name} run ${runNumber}`,
    scheduledFor,
    status: 'pending',
    trigger,
    workspaceId: automation.workspaceId,
    workspaceDisplayName: operations.getWorkspaceDisplayName(automation.workspaceId),
    sessionKind: automation.bot ? 'chat' : 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    precheckState: initialAutomationPrecheckState(automation, trigger),
    usage: null,
    error: null,
    startedAt: null,
    dispatchedAt: null,
    createdAt: now,
    phases: { scheduled: { at: now, detail: trigger } },
    ...(event ? { event } : {}),
    // Every event run names its source, even with no actor: a bot request it sends is marked as started by it.
    ...(event
      ? {
          triggeredBy: {
            source: event.source,
            event: event.event,
            ...(event.actor && { actor: event.actor }),
            ...(event.actorId && { actorId: event.actorId }),
            ...(event.place && { place: event.place })
          }
        }
      : {}),
    ...(startedBy ? { startedBy } : {})
  }
  const prev = operations.state.automationRuns
  const next = pruneAutomationRuns([...(prev ?? []), run])
  operations.state.automationRuns = next
  operations.recordAutomationRunsDelta?.(
    runTracker.computeCreatedAutomationRunDelta(prev, next, run),
    prev,
    next
  )
  if (trigger === 'manual') {
    operations.recordManualRun()
  }
  operations.flush({ touchedAutomations: false })
  return run
}

/** With an event, folds only into an event row, which then carries that latest event. */
export function recordRepeatedAutomationSkip(
  operations: AutomationRunOperations,
  automationId: string,
  error: string,
  scheduledFor: number,
  event?: AutomationRunEvent
): AutomationRun | null {
  let latest: AutomationRun | null = null
  for (const run of operations.state.automationRuns ?? []) {
    if (run.automationId === automationId && (!latest || run.createdAt > latest.createdAt)) {
      latest = run
    }
  }
  if (
    !latest ||
    (latest.status !== 'skipped_unavailable' && latest.status !== 'skipped_missed') ||
    latest.trigger !== (event ? 'event' : 'scheduled') ||
    latest.error !== error
  ) {
    return null
  }
  return foldOccurrence(operations, latest, scheduledFor, event)
}
