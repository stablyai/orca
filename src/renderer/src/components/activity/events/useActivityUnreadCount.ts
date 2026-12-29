import { useState } from 'react'

import { migrationUnsupportedToAgentStatusEntry } from '../../../../../shared/agent-status/presentation/migration-unsupported-agent-entry'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { agentAttentionTurnAt } from '#shared/agent-status/presentation/agent-turn-unread'

import { freshActivityLiveAgentState, isHistoricalActivityState } from './activity-event-state'
import { createOrphanedActivityRowCheck } from './activity-orphaned-chat'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import { useAllBotOthersWorkPaneKeys } from '@/lib/bot-own-work'

type ActivityUnreadCountSource = Pick<
  AppState,
  'acknowledgedAgentsByPaneKey' | 'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId'
> & {
  /** Per-pane "Clear completed" cutoffs; hidden events must not count as unread. */
  activityClearedAtByPaneKey?: Record<string, number>
  /** Shared-agent panes belonging to other people, excluded from the viewer's unread badge. */
  othersPaneKeys?: ReadonlySet<string>
  /** Settled chats of a deleted checkout, which the list hides. */
  isOrphanedRow?: (worktreeId: string, entry: AgentStatusEntry) => boolean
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
      if (
        isHistoricalActivityState(history.state) &&
        mutedAt < (history.attentionTurnAt ?? history.startedAt)
      ) {
        count += 1
      }
    }
    // Session-boundary idle connects (STA-3386) and monitoring snapshots create no unread events, so counting either would leave a badge with no row to clear.
    if (
      (isHistoricalActivityState(entry.state) ||
        (live && freshActivityLiveAgentState(entry, now) === 'working')) &&
      entry.sessionBoundary !== true &&
      mutedAt < agentAttentionTurnAt(entry)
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
    if (!worktreeId) {
      continue
    }
    const before = count
    countEntry(entry, source.acknowledgedAgentsByPaneKey[paneKey] ?? 0, true)
    if (count > before && source.isOrphanedRow?.(worktreeId, entry)) {
      count = before
    }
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
function createActivityUnreadCountSelector() {
  const orphanedRows = createOrphanedActivityRowCheck()
  const select = createAgentStatusEpochSelector(
    (
      state: AppState,
      migrationUnsupportedByPtyId: AppState['migrationUnsupportedByPtyId'],
      acknowledgedAgentsByPaneKey: AppState['acknowledgedAgentsByPaneKey'],
      activityClearedAtByPaneKey: AppState['activityClearedAtByPaneKey'],
      // Closing a tab can drop a pane's row without a status write.
      _rowOwnersRevision: number,
      othersPaneKeys: ReadonlySet<string>,
      _orphanedRowsRevision: number
    ) =>
      countActivityUnread({
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        migrationUnsupportedByPtyId,
        acknowledgedAgentsByPaneKey,
        activityClearedAtByPaneKey,
        othersPaneKeys,
        isOrphanedRow: orphanedRows.startScan(state)
      })
  )
  return (state: AppState, othersPaneKeys: ReadonlySet<string>): number =>
    select(
      state,
      state.migrationUnsupportedByPtyId,
      state.acknowledgedAgentsByPaneKey,
      state.activityClearedAtByPaneKey,
      state.agentStatusByPaneKey.projection.rowOwnersRevision(),
      othersPaneKeys,
      orphanedRows.revision(state)
    )
}

export function useActivityUnreadCount(): number {
  const [selectActivityUnreadCount] = useState(createActivityUnreadCountSelector)
  const othersPaneKeys = useAllBotOthersWorkPaneKeys()
  return useAppStoreWithHostStatuses((state) => selectActivityUnreadCount(state, othersPaneKeys))
}
