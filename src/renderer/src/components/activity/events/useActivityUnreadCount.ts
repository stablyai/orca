import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useState } from 'react'

import { migrationUnsupportedToAgentStatusEntry } from '../../../../../shared/agent-status/presentation/migration-unsupported-agent-entry'
import { useAppStore } from '@/store'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'

import { freshActivityLiveAgentState, isHistoricalActivityState } from './activity-event-state'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import { useAllBotOthersWorkPaneKeys } from '@/lib/bot-own-work'
import { isAbandonedActivityRow } from './activity-gone-workspace'

type ActivityUnreadCountSource = Pick<
  AppState,
  'acknowledgedAgentsByPaneKey' | 'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId'
> & {
  /** Per-pane "Clear completed" cutoffs; hidden events must not count as unread. */
  activityClearedAtByPaneKey?: Record<string, number>
  /** Shared-agent panes belonging to other people, excluded from the viewer's unread badge. */
  othersPaneKeys?: ReadonlySet<string>
  /** Panes of a deleted workspace, which Activity does not list. */
  isAbandonedRow?: (worktreeId: string, entry: AgentStatusEntry) => boolean
}

/** Counts unread historical activity and fresh current turns. */
export function countActivityUnread(source: ActivityUnreadCountSource, now = Date.now()): number {
  let count = 0
  const seenPaneKeys = new Set<string>()

  // Workspace unread flags have no Activity row to clear and must not light this badge.
  const countEntry = (entry: AgentStatusEntry, ackAt: number, live = false): void => {
    // Treat Clear completed’s per-pane cutoff as an acknowledgement floor so hidden events cannot keep the badge lit.
    const clearedAt = readWebChatMark(source, 'activityClearedAtByPaneKey', entry.paneKey) ?? 0
    const mutedAt = Math.max(ackAt, clearedAt)
    // Mirror the feed’s historical done/blocked/waiting event count.
    for (const history of entry.stateHistory) {
      if (isHistoricalActivityState(history.state) && mutedAt < history.startedAt) {
        count += 1
      }
    }
    // Session-boundary idle connects (STA-3386) and monitoring snapshots create no unread events, so counting either would leave a badge with no row to clear.
    if (
      (isHistoricalActivityState(entry.state) ||
        (live && freshActivityLiveAgentState(entry, now) === 'working')) &&
      entry.sessionBoundary !== true &&
      mutedAt < entry.stateStartedAt
    ) {
      count += 1
    }
  }

  const { projection } = source.agentStatusByPaneKey
  for (const [paneKey, entry] of source.agentStatusByPaneKey.entries()) {
    seenPaneKeys.add(paneKey)
    if (source.othersPaneKeys?.has(paneKey)) {
      continue
    }
    // Panes with no workspace row have no Activity row to clear.
    const worktreeId = projection.rowWorktree(paneKey)
    if (!worktreeId || source.isAbandonedRow?.(worktreeId, entry)) {
      continue
    }
    countEntry(entry, source.acknowledgedAgentsByPaneKey[paneKey] ?? 0, true)
  }
  for (const unsupported of Object.values(source.migrationUnsupportedByPtyId)) {
    const entry = migrationUnsupportedToAgentStatusEntry(unsupported)
    if (entry && !seenPaneKeys.has(entry.paneKey)) {
      seenPaneKeys.add(entry.paneKey)
      countEntry(entry, source.acknowledgedAgentsByPaneKey[entry.paneKey] ?? 0)
    }
  }

  return count
}

// Same-turn heartbeats preserve receipts; reducer/freshness epoch changes cover turn/state changes, stale revival and expiry.
const createActivityUnreadCountSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: AppState,
      migrationUnsupportedByPtyId: AppState['migrationUnsupportedByPtyId'],
      acknowledgedAgentsByPaneKey: AppState['acknowledgedAgentsByPaneKey'],
      activityClearedAtByPaneKey: AppState['activityClearedAtByPaneKey'],
      // Closing a tab can drop a pane's row without a status write.
      _rowOwnersRevision: number,
      othersPaneKeys: ReadonlySet<string>,
      // A loaded or changed catalog can prove a workspace gone without a status write.
      _folderCatalog: AppState['folderWorkspaceCatalogByHost'],
      _folders: AppState['folderWorkspaces'],
      _worktreeCatalog: AppState['worktreeCatalogAuthorityByRepoHost']
    ) =>
      countActivityUnread({
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        migrationUnsupportedByPtyId,
        acknowledgedAgentsByPaneKey,
        activityClearedAtByPaneKey,
        othersPaneKeys,
        isAbandonedRow: (worktreeId, entry) => isAbandonedActivityRow(state, worktreeId, entry)
      })
  )

export function useActivityUnreadCount(): number {
  const [selectActivityUnreadCount] = useState(createActivityUnreadCountSelector)
  const othersPaneKeys = useAllBotOthersWorkPaneKeys()
  return useAppStore((state) =>
    selectActivityUnreadCount(
      state,
      state.migrationUnsupportedByPtyId,
      state.acknowledgedAgentsByPaneKey,
      state.activityClearedAtByPaneKey,
      state.agentStatusByPaneKey.projection.rowOwnersRevision(),
      othersPaneKeys,
      state.folderWorkspaceCatalogByHost,
      selectFolderWorkspaces(state),
      state.worktreeCatalogAuthorityByRepoHost
    )
  )
}
