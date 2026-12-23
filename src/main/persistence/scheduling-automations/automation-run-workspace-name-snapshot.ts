import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { getAutomationLegacyRepoId } from '../../../shared/automations/history/automation-run-identity'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import * as runTracker from '../loading-store/automation-state/automation-runs-change-tracker'
import * as cm from './automation-context-migration'
import type { AutomationRunOperations } from './automation-run-operations'
import { otherHostHasWorkspace } from './automation-run-workspace-twin'

function legacyHostlessRunMatchesTargetHost(
  run: AutomationRun,
  targetHostId: ExecutionHostId,
  targetRepoId: string | null,
  sameTargetHost: (hostId: string | null | undefined) => boolean,
  getAutomationsById: () => ReadonlyMap<string, Automation>,
  hasOtherHostWorkspace: () => boolean,
  hasOtherHostRepo: (repoId: string) => boolean
): boolean {
  const automation = getAutomationsById().get(run.automationId)
  if (automation) {
    if (automation.runContext) {
      return sameTargetHost(automation.runContext.hostId)
    }
    if (automation.schedulerOwner === 'remote_host_service') {
      if (parseExecutionHostId(targetHostId)?.kind !== 'runtime') {
        return false
      }
    } else if (automation.executionTargetType === 'ssh') {
      const sshTargetId = automation.executionTargetId?.trim()
      return Boolean(sshTargetId && sameTargetHost(toSshExecutionHostId(sshTargetId)))
    } else if (
      automation.executionTargetType === 'local' &&
      targetHostId !== LOCAL_EXECUTION_HOST_ID
    ) {
      // Pre-SSH-target records on an SSH-only repo cannot be distinguished from orphaned local runs once the repo is gone.
      return false
    }
  }
  if (hasOtherHostWorkspace()) {
    return false
  }
  if (!targetRepoId && automation) {
    const legacyRepoId = getAutomationLegacyRepoId(automation)
    if (legacyRepoId && hasOtherHostRepo(legacyRepoId)) {
      return false
    }
  }
  return true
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
  const targetHostId = canonicalExecutionHostId(target.hostId) ?? target.hostId
  const sameTargetHost = (hostId: string | null | undefined): boolean =>
    (canonicalExecutionHostId(hostId) ?? hostId) === targetHostId
  // Folder UUIDs are globally unique even when the run's project host differs.
  const scope = parseWorkspaceKey(target.id)
  const hostScoped = scope?.type !== 'folder'
  const targetWorktreeId = scope?.type === 'worktree' ? scope.worktreeId : target.id
  const targetRepoId = splitWorktreeId(targetWorktreeId)?.repoId || null
  let automationsById: Map<string, Automation> | undefined
  let otherHostHasTargetWorkspace: boolean | undefined
  let otherHostRepoIds: Set<string> | undefined
  const getAutomationsById = () =>
    (automationsById ??= new Map((operations.state.automations ?? []).map((a) => [a.id, a])))
  const hasOtherHostWorkspace = (): boolean =>
    (otherHostHasTargetWorkspace ??= otherHostHasWorkspace(
      operations.state,
      targetHostId,
      targetWorktreeId,
      targetRepoId
    ))
  const hasOtherHostRepo = (repoId: string): boolean => {
    if (!otherHostRepoIds) {
      otherHostRepoIds = new Set()
      for (const repo of operations.state.repos ?? []) {
        if (!sameTargetHost(getRepoExecutionHostId(repo))) {
          otherHostRepoIds.add(repo.id)
        }
      }
    }
    return otherHostRepoIds.has(repoId)
  }
  const prev = operations.state.automationRuns
  const updatedRuns: AutomationRun[] = []
  const next = (prev ?? []).map((run) => {
    const same =
      run.workspaceId !== target.id ||
      run.workspaceDisplayName === normalizedDisplayName ||
      (hostScoped &&
        (run.runContext
          ? !sameTargetHost(run.runContext.hostId)
          : !legacyHostlessRunMatchesTargetHost(
              run,
              targetHostId,
              targetRepoId,
              sameTargetHost,
              getAutomationsById,
              hasOtherHostWorkspace,
              hasOtherHostRepo
            )))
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
