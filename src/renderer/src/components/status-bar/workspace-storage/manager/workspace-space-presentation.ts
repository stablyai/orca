import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { compareDisplayName } from '../../../../../../shared/worktree/display-name-order'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import {
  isAgentStatusFresh,
  AGENT_STATUS_STALE_AFTER_MS
} from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'

import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { MigrationUnsupportedPtyEntry } from '../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../../shared/clipboard/clipboard-text'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../../shared/quick-open/quick-open-path-search'
import type {
  WorkspaceSpaceItem,
  WorkspaceSpaceWorktree
} from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { getWorkspaceSpaceWorktreeIdentity } from './workspace-space-delete-selection'

export type WorkspaceSpaceSortKey = 'size' | 'name' | 'repo' | 'activity'
export type WorkspaceSpaceSortDirection = 'asc' | 'desc'
export const WORKSPACE_SPACE_FILTER_QUERY_MAX_BYTES = 2 * 1024

export function isWorkspaceSpaceFilterQueryTooLarge(
  query: string,
  maxBytes = WORKSPACE_SPACE_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export type WorkspaceSpaceDeleteReadiness = {
  isActive: boolean
  canOpenWorkspace?: boolean
  changedFileCount: number | null
  dirtyEditorBufferCount: number
  activeAgentCount: number
  liveTerminalCount: number
  browserTabCount: number
  reviewLabel: string | null
  issueLabel: string | null
  linearIssueLabel: string | null
}

export type WorkspaceSpaceAgentActivityInputs = {
  worktreeId: string
  tabs: readonly Pick<TerminalTab, 'id' | 'title'>[]
  agentStatusByPaneKey: AcceptedAgentStatuses
  migrationUnsupportedByPtyId: Record<string, MigrationUnsupportedPtyEntry>
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>
  ptyIdsByTabId: Record<string, string[]>
  now: number
}

export function getPaneKeyTabId(paneKey: string): string | null {
  const parsed = parsePaneKey(paneKey)
  if (parsed) {
    return parsed.tabId
  }

  // Legacy numeric pane keys still establish tab ownership and must conservatively block deletion.
  const separatorIndex = paneKey.indexOf(':')
  if (
    separatorIndex <= 0 ||
    separatorIndex !== paneKey.lastIndexOf(':') ||
    separatorIndex === paneKey.length - 1
  ) {
    return null
  }
  return paneKey.slice(0, separatorIndex)
}

function isActiveAgentState(entry: Pick<AgentStatusEntry, 'state'>): boolean {
  return entry.state === 'working' || entry.state === 'blocked' || entry.state === 'waiting'
}

function countTitleActiveAgentsForTab(
  tab: Pick<TerminalTab, 'id' | 'title'>,
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>,
  ptyIdsByTabId: Record<string, string[]>
): number {
  if (!tabHasLivePty(ptyIdsByTabId, tab.id)) {
    return 0
  }

  const paneTitles = runtimePaneTitlesByTabId[tab.id]
  if (paneTitles && Object.keys(paneTitles).length > 0) {
    return Object.values(paneTitles).filter((title) => {
      const status = detectAgentStatusFromTitle(title)
      return status === 'working' || status === 'permission'
    }).length
  }

  const status = detectAgentStatusFromTitle(tab.title)
  return status === 'working' || status === 'permission' ? 1 : 0
}

export function countWorkspaceSpaceActiveAgents({
  worktreeId,
  tabs,
  agentStatusByPaneKey,
  migrationUnsupportedByPtyId,
  runtimePaneTitlesByTabId,
  ptyIdsByTabId,
  now
}: WorkspaceSpaceAgentActivityInputs): number {
  const tabIds = new Set(tabs.map((tab) => tab.id))
  const tabsWithActiveHook = new Set<string>()
  let count = 0

  for (const [paneKey, entry] of Array.from(agentStatusByPaneKey.entries())) {
    if (!isActiveAgentState(entry)) {
      continue
    }
    if (!isAgentStatusFresh(entry, now, AGENT_STATUS_STALE_AFTER_MS)) {
      continue
    }
    const tabId = getPaneKeyTabId(entry.paneKey || paneKey)
    if (!tabId || !tabIds.has(tabId)) {
      continue
    }
    tabsWithActiveHook.add(tabId)
    count += 1
  }

  for (const entry of Object.values(migrationUnsupportedByPtyId)) {
    const tabId = entry.tabId ?? (entry.paneKey ? getPaneKeyTabId(entry.paneKey) : null)
    if (entry.worktreeId !== worktreeId && (!tabId || !tabIds.has(tabId))) {
      continue
    }
    if (tabId) {
      tabsWithActiveHook.add(tabId)
    }
    count += 1
  }

  for (const tab of tabs) {
    if (tabsWithActiveHook.has(tab.id)) {
      continue
    }
    count += countTitleActiveAgentsForTab(tab, runtimePaneTitlesByTabId, ptyIdsByTabId)
  }

  return count
}

export function getWorkspaceSpaceSearchText(worktree: WorkspaceSpaceWorktree): string {
  return [
    worktree.displayName,
    worktree.repoDisplayName,
    worktree.path,
    worktree.branch,
    worktree.status
  ]
    .join(' ')
    .toLowerCase()
}

export function getLargestWorkspaceSpaceItemSize(
  items: readonly Pick<WorkspaceSpaceItem, 'sizeBytes'>[]
): number {
  let maxSize = 0
  for (const item of items) {
    if (item.sizeBytes > maxSize) {
      maxSize = item.sizeBytes
    }
  }
  return maxSize
}

export function getLargestWorkspaceSpaceRowSize(
  rows: readonly Pick<WorkspaceSpaceWorktree, 'sizeBytes'>[]
): number {
  let maxSize = 0
  for (const row of rows) {
    if (row.sizeBytes > maxSize) {
      maxSize = row.sizeBytes
    }
  }
  return maxSize
}

function compareRows(
  left: WorkspaceSpaceWorktree,
  right: WorkspaceSpaceWorktree,
  sortKey: WorkspaceSpaceSortKey
): number {
  switch (sortKey) {
    case 'size':
      return left.sizeBytes - right.sizeBytes
    case 'name':
      return compareDisplayName(left.displayName, right.displayName)
    case 'repo':
      return (
        left.repoDisplayName.localeCompare(right.repoDisplayName) ||
        compareDisplayName(left.displayName, right.displayName)
      )
    case 'activity':
      return left.lastActivityAt - right.lastActivityAt
  }
}

export function sortWorkspaceSpaceRows(
  rows: readonly WorkspaceSpaceWorktree[],
  sortKey: WorkspaceSpaceSortKey,
  direction: WorkspaceSpaceSortDirection
): WorkspaceSpaceWorktree[] {
  const multiplier = direction === 'asc' ? 1 : -1
  return [...rows].sort((left, right) => {
    const primary = compareRows(left, right, sortKey) * multiplier
    return (
      primary ||
      right.sizeBytes - left.sizeBytes ||
      compareDisplayName(left.displayName, right.displayName)
    )
  })
}

export function filterWorkspaceSpaceRows(
  rows: readonly WorkspaceSpaceWorktree[],
  query: string,
  onlyDeletable: boolean
): WorkspaceSpaceWorktree[] {
  if (isWorkspaceSpaceFilterQueryTooLarge(query)) {
    return []
  }
  const trimmedQuery = query.trim()
  const composedQuery = toComposedSearchQuery(trimmedQuery)
  return rows.filter((row) => {
    if (onlyDeletable && !row.canDelete) {
      return false
    }
    if (!composedQuery.lower) {
      return true
    }
    return includesComposedSearchText(getWorkspaceSpaceSearchText(row), composedQuery)
  })
}

export function isWorkspaceSpaceRowReadyToDelete(
  worktree: WorkspaceSpaceWorktree,
  readiness: WorkspaceSpaceDeleteReadiness | undefined
): boolean {
  return (
    worktree.canDelete &&
    worktree.status === 'ok' &&
    !worktree.isMainWorktree &&
    readiness !== undefined &&
    readiness.canOpenWorkspace !== false &&
    !readiness.isActive &&
    readiness.changedFileCount === 0 &&
    readiness.dirtyEditorBufferCount === 0 &&
    readiness.activeAgentCount === 0 &&
    readiness.liveTerminalCount === 0 &&
    readiness.browserTabCount === 0 &&
    !readiness.reviewLabel &&
    !readiness.issueLabel &&
    !readiness.linearIssueLabel
  )
}

export function resolveWorkspaceSpaceInspectedWorktreeId(
  rows: readonly WorkspaceSpaceWorktree[],
  currentIdentity: string | null
): string | null {
  if (
    currentIdentity &&
    rows.some((row) => getWorkspaceSpaceWorktreeIdentity(row) === currentIdentity)
  ) {
    return currentIdentity
  }
  const firstReady = rows.find((row) => row.status === 'ok')
  return firstReady ? getWorkspaceSpaceWorktreeIdentity(firstReady) : null
}

export function resolveWorkspaceSpaceTreemapZoomWorktreeId(
  rows: readonly WorkspaceSpaceWorktree[],
  currentIdentity: string | null
): string | null {
  return currentIdentity &&
    rows.some(
      (row) => getWorkspaceSpaceWorktreeIdentity(row) === currentIdentity && row.status === 'ok'
    )
    ? currentIdentity
    : null
}

export function pruneWorkspaceSpaceSelectedIds(
  rows: readonly WorkspaceSpaceWorktree[],
  selectedIds: Set<string>
): Set<string> {
  if (selectedIds.size === 0) {
    return selectedIds
  }

  const validIds = new Set(rows.map(getWorkspaceSpaceWorktreeIdentity))
  let changed = false
  const nextIds = new Set<string>()
  for (const id of selectedIds) {
    if (validIds.has(id)) {
      nextIds.add(id)
    } else {
      changed = true
    }
  }
  return changed ? nextIds : selectedIds
}
