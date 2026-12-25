import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import type { WorkspaceDecisionInputs } from './workspace-space-decision-details'
import { getPaneKeyTabId } from '../manager/workspace-space-presentation'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

type GroupedInputs = Pick<
  WorkspaceDecisionInputs,
  'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId' | 'openFiles'
>

type Bucket = {
  agentStatuses: [string, NonNullable<ReturnType<AcceptedAgentStatuses['get']>>][]
  migrations: [string, WorkspaceDecisionInputs['migrationUnsupportedByPtyId'][string]][]
  openFiles: WorkspaceDecisionInputs['openFiles'][number][]
}

type OwnerRow = Pick<WorkspaceSpaceWorktree, 'worktreeId' | 'executionHostId'>

/**
 * This window's tabs, agents and browser tabs are keyed by bare worktree ID, so a same-ID row on
 * another host cannot be told apart: the active host's row owns them, else the first row.
 */
export function getWorkspaceSpaceWindowStateOwners(
  rows: readonly OwnerRow[],
  activeExecutionHostId: string | null
): Map<string, string> {
  const owners = new Map<string, string>()
  for (const row of rows) {
    const current = owners.get(row.worktreeId)
    if (
      current === undefined ||
      (activeExecutionHostId !== null && row.executionHostId === activeExecutionHostId)
    ) {
      owners.set(row.worktreeId, getWorkspaceSpaceWorktreeIdentity(row))
    }
  }
  return owners
}

export function groupWorkspaceSpaceDecisionInputs(
  rows: readonly OwnerRow[],
  tabsByWorktree: Record<string, readonly TerminalTab[]>,
  inputs: GroupedInputs,
  activeExecutionHostId: string | null = null
): Map<string, GroupedInputs> {
  const result = new Map<string, GroupedInputs>()
  if (rows.length === 0) {
    return result
  }
  const owners = getWorkspaceSpaceWindowStateOwners(rows, activeExecutionHostId)
  const buckets = new Map<string, Bucket>()
  const tabOwners = new Map<string, Set<string>>()
  for (const row of rows) {
    const identity = getWorkspaceSpaceWorktreeIdentity(row)
    if (buckets.has(identity)) {
      continue
    }
    buckets.set(identity, { agentStatuses: [], migrations: [], openFiles: [] })
    if (owners.get(row.worktreeId) !== identity) {
      continue
    }
    for (const tab of tabsByWorktree[row.worktreeId] ?? []) {
      let tabIdentities = tabOwners.get(tab.id)
      if (!tabIdentities) {
        tabIdentities = new Set()
        tabOwners.set(tab.id, tabIdentities)
      }
      tabIdentities.add(identity)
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
    const identities = new Set(tabId ? tabOwners.get(tabId) : undefined)
    const worktreeOwner = entry.worktreeId === undefined ? undefined : owners.get(entry.worktreeId)
    if (worktreeOwner !== undefined) {
      identities.add(worktreeOwner)
    }
    for (const identity of identities) {
      buckets.get(identity)?.migrations.push([key, entry])
    }
  }
  for (const file of inputs.openFiles) {
    // A file that records the host it was opened on belongs to that host's row.
    const own = file.sourceControlOwnerHostId
      ? composeWorktreeHostIdentity(file.sourceControlOwnerHostId, file.worktreeId)
      : undefined
    const identity = own !== undefined && buckets.has(own) ? own : owners.get(file.worktreeId)
    if (identity !== undefined) {
      buckets.get(identity)?.openFiles.push(file)
    }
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
