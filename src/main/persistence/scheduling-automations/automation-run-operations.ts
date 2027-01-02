import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { onceRunAllowsRetryRow } from '../../../shared/automation-once'
import {
  allowsStartRetry,
  isRetryableStartFailure
} from '../../../shared/automations/scheduling/automation-start-retry'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  isFinalAutomationRunStatus,
  runStartFailureFlags,
  type AutomationDispatchResult,
  type AutomationRun,
  type AutomationRunStarter,
  type AutomationRunTrigger,
  type ReadonlyAutomationRun,
  type SentAutomationRun
} from '../../../shared/automations/history/automation-run'
import {
  withoutLocalBotId,
  type StoredAutomationRun
} from '../../automations/run-history/automation-run-bot'
import { markAutomationRunResultIgnored } from './automation-run-ignored-results'
import { guardAutomationRunUpdate, resultErrorCodeFields } from './automation-run-update-guard'
import { normalizeSetupSkippedContent } from './automation-setup-skipped-content'
import { invalidateLocalWorktreeMetadataPruneInputsForOwners } from '../../workspaces/catalog/local-worktree-metadata-prune-gate'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { runHasEvent, type AutomationRunEvent } from '../../../shared/automation-event-triggers'
import {
  nextAutomationRunNumber,
  pruneAutomationRuns
} from '../../../shared/automations/history/automation-run-retention'
import {
  compareAutomationRunsNewestFirst,
  paginateAutomationRuns
} from '../../../shared/automations/history/automation-run-cursor'
import { foldOccurrence, touchAutomation } from './automation-run-occurrence-folding'
import * as cm from './automation-context-migration'
import * as runTracker from '../loading-store/automation-state/automation-runs-change-tracker'
export { snapshotAutomationRunWorkspaceDisplayName } from './automation-run-workspace-name-snapshot'

export type AutomationRunOperations = {
  state: PersistedState
  flush: (options?: { touchedAutomations?: boolean }) => void
  recordAutomationRunsDelta?: (
    delta: runTracker.AutomationRunsDelta | null,
    prev: readonly AutomationRun[] | undefined,
    next: readonly AutomationRun[]
  ) => void
  recordManualRun: () => void
  getWorkspaceDisplayName: (workspaceId: string | null | undefined) => string | null
}

function normalizeRun(run: ReadonlyAutomationRun): ReadonlyAutomationRun {
  const result = withoutLocalBotId(run)
  result.precheckResult = cm.normalizeAutomationPrecheckResult(run.precheckResult)
  return result
}

function normalizedNewestFirst(runs: readonly AutomationRun[]): readonly ReadonlyAutomationRun[] {
  return runs.map(normalizeRun).sort(compareAutomationRunsNewestFirst)
}

export function listAutomationRuns(state: PersistedState, automationId?: string) {
  const runs = state.automationRuns ?? []
  return normalizedNewestFirst(
    automationId ? runs.filter((r) => r.automationId === automationId) : runs
  )
}

/** Each named automation's runs, newest first, from one pass over the run history. */
export function listAutomationRunsByAutomation(
  state: PersistedState,
  automationIds: readonly string[]
) {
  const wanted = new Set(automationIds)
  if (wanted.size === 0) {
    return new Map<string, readonly ReadonlyAutomationRun[]>()
  }
  const grouped = Map.groupBy(
    (state.automationRuns ?? []).filter((run) => wanted.has(run.automationId)),
    (run) => run.automationId
  )
  return new Map([...grouped].map(([id, runs]) => [id, normalizedNewestFirst(runs)]))
}

export function listAutomationRunsPage(
  state: PersistedState,
  automationId: string | undefined,
  limit = 100,
  cursor?: string
) {
  // Paging uses only createdAt and id. Normalize only the rows the caller receives.
  const runs = state.automationRuns ?? []
  const selected = automationId ? runs.filter((r) => r.automationId === automationId) : runs.slice()
  const page = paginateAutomationRuns(
    selected.sort(compareAutomationRunsNewestFirst),
    limit,
    cursor
  )
  return { ...page, runs: page.runs.map(normalizeRun) }
}

export function createAutomationRun(
  operations: AutomationRunOperations,
  automation: Automation,
  scheduledFor: number,
  trigger: AutomationRunTrigger = 'scheduled',
  event?: AutomationRunEvent,
  // Chosen ahead when something must name the run before it exists.
  id: string = randomUUID(),
  startedBy?: AutomationRunStarter,
  rerunOf?: ReadonlyAutomationRun
): AutomationRun {
  const rerun = rerunOf && {
    sourceRunId: rerunOf.id,
    originalRunId: rerunOf.rerun?.originalRunId ?? rerunOf.id
  }
  const retriesStart =
    trigger === 'scheduled' &&
    (operations.state.automationRuns ?? []).some(
      (run) =>
        run.automationId === automation.id &&
        run.trigger === 'scheduled' &&
        run.scheduledFor === scheduledFor &&
        isRetryableStartFailure(run)
    )
  const existing = (operations.state.automationRuns ?? []).find(
    (run) =>
      run.automationId === automation.id &&
      run.trigger === trigger &&
      (rerun
        ? run.rerun?.originalRunId === rerun.originalRunId &&
          !isFinalAutomationRunStatus(run.status)
        : !(automation.once ? onceRunAllowsRetryRow(run) : retriesStart && allowsStartRetry(run)) &&
          (trigger === 'event'
            ? event !== undefined && runHasEvent(run, event.key)
            : run.scheduledFor === scheduledFor))
  )
  if (existing) {
    return existing
  }
  const now = Date.now()
  const scheduledTimezone = rerunOf ? rerunOf.scheduledTimezone : automation.timezone
  // Retention prunes history, so derive the next ordinal from the newest survivor rather than count.
  const runNumber = nextAutomationRunNumber(
    (operations.state.automationRuns ?? []).filter((run) => run.automationId === automation.id)
  )
  const run = {
    id,
    automationId: automation.id,
    botIdAtAdmission: automation.bot?.botId ?? null,
    runNumber,
    runContext: automation.runContext ?? null,
    sourceContext: automation.sourceContext ?? null,
    title: `${automation.name} run ${runNumber}`,
    scheduledFor,
    ...(scheduledTimezone ? { scheduledTimezone } : {}),
    ...(rerun ? { rerun } : {}),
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
    usage: null,
    error: null,
    startedAt: null,
    dispatchedAt: null,
    createdAt: now,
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
    ...(automation.bot?.resultsTo ? { resultsTo: automation.bot.resultsTo } : {}),
    ...(startedBy ? { startedBy } : {})
  } satisfies SentAutomationRun & StoredAutomationRun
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
  automation: Pick<Automation, 'id' | 'bot'>,
  error: string,
  scheduledFor: number,
  event?: AutomationRunEvent
): AutomationRun | null {
  let latest: StoredAutomationRun | null = null
  for (const run of operations.state.automationRuns ?? []) {
    if (run.automationId === automation.id && (!latest || run.createdAt > latest.createdAt)) {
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
  return foldOccurrence(operations, latest, scheduledFor, event, automation.bot?.botId ?? null)
}

export function updateAutomationRun(
  operations: AutomationRunOperations,
  result: AutomationDispatchResult
): AutomationRun {
  const guarded = guardAutomationRunUpdate(
    (operations.state.automationRuns ?? []).find((entry) => entry.id === result.runId),
    result
  )
  if ('ignored' in guarded) {
    return guarded.ignored
  }
  const { errorCode: _c, errorParams: _p, providerDetail: _d, ...current } = guarded.previous
  const now = Date.now()
  const workspaceId = result.workspaceId ?? current.workspaceId
  const workspaceDisplayName = Object.hasOwn(result, 'workspaceDisplayName')
    ? cm.normalizeAutomationRunWorkspaceDisplayName(result.workspaceDisplayName ?? null)
    : null
  const updated: AutomationRun = {
    ...current,
    status: result.status,
    sessionKind: result.sessionKind ?? current.sessionKind,
    chatSessionId: Object.hasOwn(result, 'chatSessionId')
      ? (result.chatSessionId ?? null)
      : current.chatSessionId,
    workspaceId,
    workspaceDisplayName:
      workspaceDisplayName ??
      cm.normalizeAutomationRunWorkspaceDisplayName(current.workspaceDisplayName ?? null) ??
      operations.getWorkspaceDisplayName(workspaceId),
    terminalSessionId: Object.hasOwn(result, 'terminalSessionId')
      ? (result.terminalSessionId ?? null)
      : current.terminalSessionId,
    terminalPaneKey: cm.normalizeAutomationRunTerminalPaneKey(
      Object.hasOwn(result, 'terminalPaneKey') ? result.terminalPaneKey : current.terminalPaneKey
    ),
    terminalPtyId: cm.normalizeAutomationRunTerminalPtyId(
      Object.hasOwn(result, 'terminalPtyId') ? result.terminalPtyId : current.terminalPtyId
    ),
    outputSnapshot: cm.normalizeAutomationRunOutputSnapshot(
      Object.hasOwn(result, 'outputSnapshot') ? result.outputSnapshot : current.outputSnapshot
    ),
    precheckResult: cm.normalizeAutomationPrecheckResult(
      Object.hasOwn(result, 'precheckResult') ? result.precheckResult : current.precheckResult
    ),
    usage: Object.hasOwn(result, 'usage') ? (result.usage ?? null) : (current.usage ?? null),
    // Its other fields (terminal references, usage) still update; its outcome is the cancel.
    error:
      guarded.previous.error === AUTOMATION_RUN_CANCELLED_ERROR
        ? guarded.previous.error
        : (result.error ?? null),
    ...resultErrorCodeFields(result, guarded.previous),
    startedAt: current.startedAt ?? now,
    dispatchedAt:
      result.status === 'dispatched' ? (result.dispatchedAt ?? now) : current.dispatchedAt,
    ...(result.handledInTurn ? { handledInTurn: true as const } : {}),
    ...runStartFailureFlags(result, current),
    // Launch evidence is durable: the first recorded dispatch-start time survives later rewrites.
    ...((current.launchedAt ?? result.launchedAt) !== undefined
      ? { launchedAt: current.launchedAt ?? result.launchedAt }
      : {}),
    // Later updates (completion) keep the dispatch's note.
    ...(result.setupSkippedReason === 'setup-changed'
      ? {
          setupSkippedReason: result.setupSkippedReason,
          ...normalizeSetupSkippedContent(result.setupSkippedContent)
        }
      : {})
  }
  // A late same-status result (e.g. dispatch_failed after cancel) that changes no effective field must
  // not replace history, touch the automation, flush, or re-announce.
  if (
    isFinalAutomationRunStatus(guarded.previous.status) &&
    isDeepStrictEqual(guarded.previous, updated)
  ) {
    return markAutomationRunResultIgnored(guarded.previous)
  }
  const prev = operations.state.automationRuns
  const { nextRuns, delta } = runTracker.replaceAutomationRunById(prev, result.runId, updated)
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, prev, nextRuns)
  if (!isFinalAutomationRunStatus(current.status) && isFinalAutomationRunStatus(updated.status)) {
    // Final runs stop pinning their own workspace's metadata (#17775).
    invalidateLocalWorktreeMetadataPruneInputsForOwners(
      [current.workspaceId],
      'automation-run-finished'
    )
  }
  const touchedAutomations = touchAutomation(operations.state, updated.automationId, now)
  operations.flush({ touchedAutomations })
  return updated
}
