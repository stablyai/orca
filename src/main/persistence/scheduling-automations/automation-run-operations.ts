import { isDeepStrictEqual } from 'node:util'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  isFinalAutomationRunStatus,
  runStartFailureFlags,
  type AutomationDispatchResult,
  type AutomationRun,
  type ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import { markAutomationRunResultIgnored } from './automation-run-ignored-results'
import { guardAutomationRunUpdate, resultErrorCodeFields } from './automation-run-update-guard'
import { normalizeSetupSkippedContent } from './automation-setup-skipped-content'
import { invalidateLocalWorktreeMetadataPruneInputsForOwners } from '../../workspaces/catalog/local-worktree-metadata-prune-gate'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { automationRunLifecycleFields } from '../../../shared/automations/history/automation-run-lifecycle'
import {
  compareAutomationRunsNewestFirst,
  paginateAutomationRuns
} from '../../../shared/automations/history/automation-run-cursor'
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { touchAutomation } from './automation-run-occurrence-folding'
import * as cm from './automation-context-migration'
import * as runTracker from '../loading-store/automation-state/automation-runs-change-tracker'

export { createAutomationRun, recordRepeatedAutomationSkip } from './automation-run-creation'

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

function normalizedNewestFirst(runs: readonly AutomationRun[]): readonly ReadonlyAutomationRun[] {
  return runs
    .map((run) => ({
      ...run,
      precheckResult: cm.normalizeAutomationPrecheckResult(run.precheckResult)
    }))
    .sort(compareAutomationRunsNewestFirst)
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
  return paginateAutomationRuns(listAutomationRuns(state, automationId), limit, cursor)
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
    artifactCheckResult: cm.normalizeAutomationPrecheckResult(
      Object.hasOwn(result, 'artifactCheckResult')
        ? result.artifactCheckResult
        : current.artifactCheckResult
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
  const lifecycle = automationRunLifecycleFields(guarded.previous, result, updated, now)
  const merged: AutomationRun = {
    ...updated,
    ...(lifecycle.phases !== undefined ? { phases: lifecycle.phases } : {}),
    ...(lifecycle.precheckState !== undefined ? { precheckState: lifecycle.precheckState } : {}),
    ...(lifecycle.artifact !== undefined ? { artifact: lifecycle.artifact } : {}),
    ...(lifecycle.verifyState !== undefined ? { verifyState: lifecycle.verifyState } : {}),
    ...(lifecycle.delivery !== undefined ? { delivery: lifecycle.delivery } : {}),
    ...(lifecycle.failureStage !== undefined ? { failureStage: lifecycle.failureStage } : {})
  }
  // A late same-status result (e.g. dispatch_failed after cancel) that changes no effective field must
  // not replace history, touch the automation, flush, or re-announce.
  if (
    isFinalAutomationRunStatus(guarded.previous.status) &&
    isDeepStrictEqual(guarded.previous, merged)
  ) {
    return markAutomationRunResultIgnored(guarded.previous)
  }
  const prev = operations.state.automationRuns
  const { nextRuns, delta } = runTracker.replaceAutomationRunById(prev, result.runId, merged)
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, prev, nextRuns)
  if (!isFinalAutomationRunStatus(current.status) && isFinalAutomationRunStatus(merged.status)) {
    // Final runs stop pinning their own workspace's metadata (#17775).
    invalidateLocalWorktreeMetadataPruneInputsForOwners(
      [current.workspaceId],
      'automation-run-finished'
    )
  }
  const touchedAutomations = touchAutomation(operations.state, merged.automationId, now)
  operations.flush({ touchedAutomations })
  return merged
}

export function snapshotAutomationRunWorkspaceDisplayName(
  operations: AutomationRunOperations,
  target: HostWorktreeTarget,
  displayName: string
): number {
  const normalizedDisplayName = cm.normalizeAutomationRunWorkspaceDisplayName(displayName)
  if (!normalizedDisplayName) {
    return 0
  }
  // Folder UUIDs are globally unique even when the run's project host differs.
  const hostScoped = parseWorkspaceKey(target.id)?.type !== 'folder'
  const prev = operations.state.automationRuns
  const updatedRuns: AutomationRun[] = []
  const next = (prev ?? []).map((run) => {
    const same =
      run.workspaceId !== target.id ||
      (hostScoped && run.runContext && run.runContext.hostId !== target.hostId) ||
      run.workspaceDisplayName === normalizedDisplayName
    if (same) {
      return run
    }
    const nextRun = { ...run, workspaceDisplayName: normalizedDisplayName }
    updatedRuns.push(nextRun)
    return nextRun
  })
  operations.state.automationRuns = next
  operations.recordAutomationRunsDelta?.(
    runTracker.computeUpdatedRunsDelta(updatedRuns),
    prev,
    next
  )
  if (updatedRuns.length > 0) {
    operations.flush({ touchedAutomations: false })
  }
  return updatedRuns.length
}
