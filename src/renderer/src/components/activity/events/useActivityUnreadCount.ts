import { useState } from 'react'

import { migrationUnsupportedToAgentStatusEntry } from '../../../../../shared/agent-status/presentation/migration-unsupported-agent-entry'
import { useAppStore } from '@/store'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'

import { freshActivityLiveAgentState, isHistoricalActivityState } from './activity-event-state'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import { useAllBotOthersWorkPaneKeys } from '@/lib/bot-own-work'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isExecutionHostHidden } from '../../../../../shared/execution-host/hidden-remote-hosts'
import { useHiddenExecutionHostIds } from '@/runtime/hosts/hidden/use-hidden-remote-hosts'
import { getAgentPaneExecutionHost } from '@/store/slices/agent-status/pane-authority/agent-pane-execution-host'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'

type ActivityUnreadCountSource = Pick<
  AppState,
  'acknowledgedAgentsByPaneKey' | 'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId'
> & {
  /** Per-pane "Clear completed" cutoffs; hidden events must not count as unread. */
  activityClearedAtByPaneKey?: Record<string, number>
  /** Shared-agent panes belonging to other people, excluded from the viewer's unread badge. */
  othersPaneKeys?: ReadonlySet<string>
  /** Panes owned by hidden remote hosts, excluded from the unread badge. */
  isPaneOnHiddenHost?: (paneKey: string, worktreeId: string) => boolean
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
    if (!worktreeId || source.isPaneOnHiddenHost?.(paneKey, worktreeId)) {
      continue
    }
    countEntry(entry, source.acknowledgedAgentsByPaneKey[paneKey] ?? 0, true)
  }
  for (const unsupported of Object.values(source.migrationUnsupportedByPtyId)) {
    const entry = migrationUnsupportedToAgentStatusEntry(unsupported)
    if (entry && !seenPaneKeys.has(entry.paneKey)) {
      const worktreeId = projection.rowWorktree(entry.paneKey)
      if (worktreeId && source.isPaneOnHiddenHost?.(entry.paneKey, worktreeId)) {
        continue
      }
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
      hiddenHostIds: ReadonlySet<ExecutionHostId>
    ) =>
      countActivityUnread({
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        migrationUnsupportedByPtyId,
        acknowledgedAgentsByPaneKey,
        activityClearedAtByPaneKey,
        othersPaneKeys,
        ...(hiddenHostIds.size > 0
          ? {
              isPaneOnHiddenHost: (paneKey: string, worktreeId: string) => {
                const entry = state.agentStatusByPaneKey.get(paneKey)
                const paneHost = getAgentPaneExecutionHost(state, paneKey, entry)
                if (
                  paneHost &&
                  paneHost !== 'foreign' &&
                  isExecutionHostHidden(paneHost, hiddenHostIds)
                ) {
                  return true
                }
                return isExecutionHostHidden(
                  getResolvedExecutionHostIdForWorktree(state, worktreeId),
                  hiddenHostIds
                )
              }
            }
          : {})
      })
  )

export function useActivityUnreadCount(): number {
  const [selectActivityUnreadCount] = useState(createActivityUnreadCountSelector)
  const othersPaneKeys = useAllBotOthersWorkPaneKeys()
  const hiddenHostIds = useHiddenExecutionHostIds()
  return useAppStore((state) =>
    selectActivityUnreadCount(
      state,
      state.migrationUnsupportedByPtyId,
      state.acknowledgedAgentsByPaneKey,
      state.activityClearedAtByPaneKey,
      state.agentStatusByPaneKey.projection.rowOwnersRevision(),
      othersPaneKeys,
      hiddenHostIds
    )
  )
}
