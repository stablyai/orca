import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { getAutomationLegacyRepoId } from '../../../shared/automations/history/automation-run-identity'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import * as runTracker from '../loading-store/automation-state/automation-runs-change-tracker'
import * as cm from './automation-context-migration'
import type { AutomationRunOperations } from './automation-run-operations'

function legacyHostlessRunMatchesTargetHost(
  run: AutomationRun,
  target: HostWorktreeTarget,
  targetRepoId: string | null,
  getAutomationsById: () => ReadonlyMap<string, Automation>,
  hasOtherHostRepo: (repoId: string) => boolean
): boolean {
  const automation = getAutomationsById().get(run.automationId)
  if (automation) {
    if (automation.runContext) {
      return automation.runContext.hostId === target.hostId
    }
    if (automation.schedulerOwner === 'remote_host_service') {
      if (parseExecutionHostId(target.hostId)?.kind !== 'runtime') {
        return false
      }
    } else if (automation.executionTargetType === 'ssh') {
      const sshTargetId = automation.executionTargetId?.trim()
      return Boolean(sshTargetId && toSshExecutionHostId(sshTargetId) === target.hostId)
    } else if (
      automation.executionTargetType === 'local' &&
      target.hostId !== LOCAL_EXECUTION_HOST_ID
    ) {
      // Pre-SSH-target records on an SSH-only repo cannot be distinguished from orphaned local runs once the repo is gone.
      return false
    }
  }
  if (hasOtherHostRepo(targetRepoId ?? target.id)) {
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
  // Folder UUIDs are globally unique even when the run's project host differs.
  const hostScoped = parseWorkspaceKey(target.id)?.type !== 'folder'
  const targetRepoId = splitWorktreeId(target.id)?.repoId || null
  let automationsById: Map<string, Automation> | undefined
  let otherHostRepoIds: Set<string> | undefined
  const getAutomationsById = () =>
    (automationsById ??= new Map((operations.state.automations ?? []).map((a) => [a.id, a])))
  const hasOtherHostRepo = (repoId: string): boolean => {
    if (!otherHostRepoIds) {
      otherHostRepoIds = new Set()
      for (const repo of operations.state.repos ?? []) {
        if (getRepoExecutionHostId(repo) !== target.hostId) {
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
          ? run.runContext.hostId !== target.hostId
          : !legacyHostlessRunMatchesTargetHost(
              run,
              target,
              targetRepoId,
              getAutomationsById,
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
