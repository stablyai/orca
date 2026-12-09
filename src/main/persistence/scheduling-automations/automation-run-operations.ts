import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun,
  type AutomationRunTrigger,
  type ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import { markAutomationRunResultIgnored } from './automation-run-ignored-results'
import { guardAutomationRunUpdate, resultErrorCodeFields } from './automation-run-update-guard'
import { isSessionOnlyRunUpdate } from './automation-run-session-update'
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
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { foldOccurrence, touchAutomation } from './automation-run-occurrence-folding'
import {
  normalizeAutomationPrecheckResult,
  normalizeAutomationRunOutputSnapshot,
  normalizeAutomationRunTerminalPaneKey,
  normalizeAutomationRunTerminalPtyId,
  normalizeAutomationRunWorkspaceDisplayName
} from './automation-context-migration'

import {
  computeCreatedAutomationRunDelta,
  computeUpdatedRunsDelta,
  replaceAutomationRunById,
  type AutomationRunsDelta
} from '../loading-store/automation-state/automation-runs-change-tracker'

export type AutomationRunOperations = {
  state: PersistedState
  flush: (options?: { touchedAutomations?: boolean }) => void
  recordAutomationRunsDelta?: (
    delta: AutomationRunsDelta | null,
    prev: readonly AutomationRun[] | undefined,
    next: readonly AutomationRun[]
  ) => void
  recordManualRun: () => void
  getWorkspaceDisplayName: (workspaceId: string | null | undefined) => string | null
}

function normalizedNewestFirst(runs: readonly AutomationRun[]): readonly ReadonlyAutomationRun[] {
  return runs
    .map((run) => ({
      ...run,
      precheckResult: normalizeAutomationPrecheckResult(run.precheckResult)
    }))
    .sort(compareAutomationRunsNewestFirst)
}

export function listAutomationRuns(state: PersistedState, automationId?: string) {
  const runs = state.automationRuns ?? []
  return normalizedNewestFirst(
    automationId ? runs.filter((run) => run.automationId === automationId) : runs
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
  return paginateAutomationRuns(listAutomationRuns(state, automationId), limit, cursor)
}

export function createAutomationRun(
  operations: AutomationRunOperations,
  automation: Automation,
  scheduledFor: number,
  trigger: AutomationRunTrigger = 'scheduled',
  event?: AutomationRunEvent,
  // Chosen ahead when something must name the run before it exists.
  id: string = randomUUID()
): AutomationRun {
  // An event run is keyed by its source event; others by their occurrence. A skipped run on a
  // run-once wait never claimed its run, so retrying the same deadline creates a fresh pending row.
  const existing = (operations.state.automationRuns ?? []).find(
    (run) =>
      run.automationId === automation.id &&
      (trigger === 'event'
        ? run.trigger === 'event' && event !== undefined && runHasEvent(run, event.key)
        : run.trigger !== 'event' &&
          run.scheduledFor === scheduledFor &&
          !(automation.once && run.status === 'skipped_unavailable'))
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
            ...(event.actor ? { actor: event.actor } : {}),
            ...(event.actorId ? { actorId: event.actorId } : {}),
            ...(event.place ? { place: event.place } : {})
          }
        }
      : {})
  }
  const prev = operations.state.automationRuns
  const next = pruneAutomationRuns([...(prev ?? []), run])
  operations.state.automationRuns = next
  operations.recordAutomationRunsDelta?.(
    computeCreatedAutomationRunDelta(prev, next, run),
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
  const latest = (operations.state.automationRuns ?? [])
    .filter((run) => run.automationId === automationId)
    .reduce<AutomationRun | null>(
      (newest, run) => (!newest || run.createdAt > newest.createdAt ? run : newest),
      null
    )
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
  const { previous } = guarded
  const now = Date.now()
  const { errorCode: _code, errorParams: _params, ...current } = previous
  const workspaceId = result.workspaceId ?? current.workspaceId
  const workspaceDisplayName = Object.hasOwn(result, 'workspaceDisplayName')
    ? normalizeAutomationRunWorkspaceDisplayName(result.workspaceDisplayName ?? null)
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
      normalizeAutomationRunWorkspaceDisplayName(current.workspaceDisplayName ?? null) ??
      operations.getWorkspaceDisplayName(workspaceId),
    terminalSessionId: Object.hasOwn(result, 'terminalSessionId')
      ? (result.terminalSessionId ?? null)
      : current.terminalSessionId,
    terminalPaneKey: Object.hasOwn(result, 'terminalPaneKey')
      ? normalizeAutomationRunTerminalPaneKey(result.terminalPaneKey)
      : normalizeAutomationRunTerminalPaneKey(current.terminalPaneKey),
    terminalPtyId: Object.hasOwn(result, 'terminalPtyId')
      ? normalizeAutomationRunTerminalPtyId(result.terminalPtyId)
      : normalizeAutomationRunTerminalPtyId(current.terminalPtyId),
    outputSnapshot: Object.hasOwn(result, 'outputSnapshot')
      ? normalizeAutomationRunOutputSnapshot(result.outputSnapshot)
      : normalizeAutomationRunOutputSnapshot(current.outputSnapshot),
    precheckResult: Object.hasOwn(result, 'precheckResult')
      ? normalizeAutomationPrecheckResult(result.precheckResult)
      : normalizeAutomationPrecheckResult(current.precheckResult),
    usage: Object.hasOwn(result, 'usage') ? (result.usage ?? null) : (current.usage ?? null),
    // Its other fields (terminal references, usage) still update; its outcome is the cancel.
    error:
      previous.error === AUTOMATION_RUN_CANCELLED_ERROR ? previous.error : (result.error ?? null),
    ...resultErrorCodeFields(result, previous),
    startedAt: current.startedAt ?? now,
    dispatchedAt:
      result.status === 'dispatched' ? (result.dispatchedAt ?? now) : current.dispatchedAt,
    ...(result.handledInTurn ? { handledInTurn: true as const } : {}),
    // Launch evidence is durable: the first recorded dispatch-start time survives later rewrites.
    ...((current.launchedAt ?? result.launchedAt) !== undefined
      ? { launchedAt: current.launchedAt ?? result.launchedAt }
      : {}),
    ...(result.session ? { session: result.session } : {}),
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
  if (isFinalAutomationRunStatus(previous.status) && isDeepStrictEqual(previous, updated)) {
    return markAutomationRunResultIgnored(previous)
  }
  const prev = operations.state.automationRuns
  const { nextRuns, delta } = replaceAutomationRunById(prev, result.runId, updated)
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, prev, nextRuns)
  if (!isFinalAutomationRunStatus(current.status) && isFinalAutomationRunStatus(updated.status)) {
    // Final runs stop pinning their own workspace's metadata (#17775).
    invalidateLocalWorktreeMetadataPruneInputsForOwners(
      [current.workspaceId],
      'automation-run-finished'
    )
  }
  const touch = !isSessionOnlyRunUpdate(previous, updated)
  const touchedAutomations = touch && touchAutomation(operations.state, updated.automationId, now)
  operations.flush({ touchedAutomations })
  return updated
}

export function snapshotAutomationRunWorkspaceDisplayName(
  operations: AutomationRunOperations,
  target: HostWorktreeTarget,
  displayName: string
): number {
  const normalizedDisplayName = normalizeAutomationRunWorkspaceDisplayName(displayName)
  if (!normalizedDisplayName) {
    return 0
  }
  // Folder UUIDs are globally unique even when the run's project host differs.
  const hostScoped = parseWorkspaceKey(target.id)?.type !== 'folder'
  const prev = operations.state.automationRuns
  const updatedRuns: AutomationRun[] = []
  const next = (prev ?? []).map((run) => {
    if (
      run.workspaceId !== target.id ||
      // Match same-ID runs by host when their context provides proof.
      (hostScoped && run.runContext && run.runContext.hostId !== target.hostId) ||
      run.workspaceDisplayName === normalizedDisplayName
    ) {
      return run
    }
    const nextRun = { ...run, workspaceDisplayName: normalizedDisplayName }
    updatedRuns.push(nextRun)
    return nextRun
  })
  operations.state.automationRuns = next
  operations.recordAutomationRunsDelta?.(computeUpdatedRunsDelta(updatedRuns), prev, next)
  if (updatedRuns.length > 0) {
    operations.flush({ touchedAutomations: false })
  }
  return updatedRuns.length
}
