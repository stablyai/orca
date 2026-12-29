import type { AppState } from '@/store/types'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import type { WorkspaceDecisionInputs } from './workspace-space-decision-details'
import { getPaneKeyTabId } from '../manager/workspace-space-presentation'

type GroupedInputs = Pick<
  WorkspaceDecisionInputs,
  'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId' | 'openFiles'
>

type Bucket = {
  agentStatuses: [string, NonNullable<ReturnType<AcceptedAgentStatuses['get']>>][]
  migrations: [string, WorkspaceDecisionInputs['migrationUnsupportedByPtyId'][string]][]
  openFiles: WorkspaceDecisionInputs['openFiles'][number][]
}

export function groupWorkspaceSpaceDecisionInputs(
  rows: readonly Pick<WorkspaceSpaceWorktree, 'worktreeId'>[],
  tabsByWorktree: Record<string, readonly TerminalTab[]>,
  inputs: GroupedInputs
): Map<string, GroupedInputs> {
  const result = new Map<string, GroupedInputs>()
  if (rows.length === 0) {
    return result
  }
  const buckets = new Map<string, Bucket>()
  const tabOwners = new Map<string, Set<string>>()
  for (const row of rows) {
    if (buckets.has(row.worktreeId)) {
      continue
    }
    buckets.set(row.worktreeId, {
      agentStatuses: [],
      migrations: [],
      openFiles: []
    })
    for (const tab of tabsByWorktree[row.worktreeId] ?? []) {
      let owners = tabOwners.get(tab.id)
      if (!owners) {
        owners = new Set()
        tabOwners.set(tab.id, owners)
      }
      owners.add(row.worktreeId)
    }
  }
  for (const [key, entry] of Array.from(inputs.agentStatusByPaneKey.entries())) {
    const tabId = getPaneKeyTabId(entry.paneKey || key)
    if (!tabId) {
      continue
    }
    for (const owner of tabOwners.get(tabId) ?? []) {
      buckets.get(owner)?.agentStatuses.push([key, entry])
    }
  }
  for (const [key, entry] of Object.entries(inputs.migrationUnsupportedByPtyId)) {
    const tabId = entry.tabId ?? (entry.paneKey ? getPaneKeyTabId(entry.paneKey) : null)
    const owners = new Set(tabId ? tabOwners.get(tabId) : undefined)
    if (entry.worktreeId !== undefined && buckets.has(entry.worktreeId)) {
      owners.add(entry.worktreeId)
    }
    for (const owner of owners) {
      buckets.get(owner)?.migrations.push([key, entry])
    }
  }
  for (const file of inputs.openFiles) {
    buckets.get(file.worktreeId)?.openFiles.push(file)
  }
  for (const [id, bucket] of buckets) {
    result.set(id, {
      agentStatusByPaneKey: acceptedAgentStatuses(bucket.agentStatuses),
      migrationUnsupportedByPtyId: Object.fromEntries(bucket.migrations),
      openFiles: bucket.openFiles
    })
  }
  return result
}

export function getWorkspaceSpaceWorktreeRecord(
  worktreesByRepo: AppState['worktreesByRepo'],
  worktree: WorkspaceSpaceWorktree
) {
  return worktree.executionHostId
    ? getWorktreeOnHostFromState({ worktreesByRepo }, worktree.worktreeId, worktree.executionHostId)
    : worktree.isRemote
      ? undefined
      : getIndexedWorktreesById(worktreesByRepo, worktree.worktreeId).find(
          (row) =>
            !row.runtimeOwnerEnvironmentId &&
            (!row.hostId || row.hostId === LOCAL_EXECUTION_HOST_ID)
        )
}
