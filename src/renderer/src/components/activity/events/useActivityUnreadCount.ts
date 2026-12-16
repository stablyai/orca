import { useState } from 'react'

import { migrationUnsupportedToAgentStatusEntry } from '../../../../../shared/agent-status/presentation/migration-unsupported-agent-entry'
import { useAppStore } from '@/store'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import type { AppState } from '@/store/types'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import { selectVisibleAgentOrchestration } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { entryWithRuntimeOrchestration } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-orchestration'

import { freshActivityLiveAgentState, isHistoricalActivityState } from './activity-event-state'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import { namesOtherParent, nonBlankId } from '../threads/activity-thread-child-agent'

type Statuses = AppState['agentStatusByPaneKey']
type Contexts = Record<string, AgentStatusOrchestrationContext> | undefined

type ActivityUnreadCountSource = Pick<
  AppState,
  'acknowledgedAgentsByPaneKey' | 'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId'
> & {
  /** Per-pane "Clear completed" cutoffs; hidden events must not count as unread. */
  activityClearedAtByPaneKey?: Record<string, number>
  /** The visible orchestration Activity rows read. */
  orchestrationByPaneKey?: Record<string, AgentStatusOrchestrationContext>
}

/** The orchestration this pane's Activity row reads, with the row builder's precedence. */
function rowOrchestration(
  entry: AgentStatusEntry,
  contexts: Contexts
): AgentStatusOrchestrationContext | undefined {
  return entry.orchestration || contexts?.[entry.paneKey]
    ? entryWithRuntimeOrchestration(entry, contexts).orchestration
    : undefined
}

/** The parent a row resolves to as the list does: a listed pane parent first, then its handle. */
function resolvedParent(statuses: Statuses, key: string, contexts: Contexts): string | undefined {
  const entry = statuses.get(key)
  const orchestration = entry && rowOrchestration(entry, contexts)
  const parentPane = nonBlankId(orchestration?.parentPaneKey)
  if (
    parentPane !== undefined &&
    parentPane !== key &&
    statuses.projection.rowWorktree(parentPane)
  ) {
    return `pane:${parentPane}`
  }
  const parentHandle = nonBlankId(orchestration?.parentTerminalHandle)
  return parentHandle === undefined ? undefined : `handle:${parentHandle}`
}

/**
 * The one parent every listed row on `handle` resolves to, else null. The list resolves a shared handle by list
 * order, unknown here, so a tie undercounts rather than sticking. Memoized: each bucket is read once per count.
 */
function handleBucketParent(
  statuses: Statuses,
  handle: string,
  contexts: Contexts,
  memo: Map<string, string | null>
): string | null {
  const known = memo.get(handle)
  if (known !== undefined) {
    return known
  }
  let parent: string | null | undefined
  for (const key of statuses.projection.handleKeys(handle)) {
    if (!statuses.projection.rowWorktree(key)) {
      continue
    }
    const next = resolvedParent(statuses, key, contexts) ?? null
    parent = parent === undefined || parent === next ? next : null
    if (parent === null) {
      break
    }
  }
  memo.set(handle, parent ?? null)
  return parent ?? null
}

/** A two-pane cycle stays listed as flat rows, so its panes keep counting. */
function inTwoPaneCycle(
  statuses: Statuses,
  paneKey: string,
  ownHandle: string | undefined,
  orchestration: AgentStatusOrchestrationContext,
  contexts: Contexts,
  handleMemo: Map<string, string | null>
): boolean {
  const parentPane = nonBlankId(orchestration.parentPaneKey)
  const parentHandle = nonBlankId(orchestration.parentTerminalHandle)
  let partnerParent: string | null | undefined
  if (parentPane !== undefined && statuses.projection.rowWorktree(parentPane)) {
    partnerParent = resolvedParent(statuses, parentPane, contexts)
  } else if (parentHandle !== undefined) {
    // This row's own handle differs from `parentHandle`, so it is never in that bucket.
    partnerParent = handleBucketParent(statuses, parentHandle, contexts, handleMemo)
  }
  return (
    partnerParent === `pane:${paneKey}` ||
    (ownHandle !== undefined && partnerParent === `handle:${ownHandle}`)
  )
}

/** A finished worker the list folds under a coordinator, present or gone; Mark all read never reaches it. */
function isFoldedFinishedWorker(
  statuses: Statuses,
  paneKey: string,
  entry: AgentStatusEntry,
  contexts: Contexts,
  handleMemo: Map<string, string | null>
): boolean {
  const orchestration = rowOrchestration(entry, contexts)
  const ownHandle = nonBlankId(entry.terminalHandle)
  return (
    orchestration !== undefined &&
    namesOtherParent(orchestration, paneKey, ownHandle) &&
    !inTwoPaneCycle(statuses, paneKey, ownHandle, orchestration, contexts, handleMemo)
  )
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

  const statuses = source.agentStatusByPaneKey
  const handleMemo = new Map<string, string | null>()
  for (const [paneKey, entry] of statuses.entries()) {
    seenPaneKeys.add(paneKey)
    // Panes with no workspace row have no Activity row to clear.
    if (!statuses.projection.rowWorktree(paneKey)) {
      continue
    }
    if (
      entry.state === 'done' &&
      isFoldedFinishedWorker(statuses, paneKey, entry, source.orchestrationByPaneKey, handleMemo)
    ) {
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
export function createActivityUnreadCountSelector(): (state: AppState) => number {
  const select = createAgentStatusEpochSelector(
    (
      state: AppState,
      migrationUnsupportedByPtyId: AppState['migrationUnsupportedByPtyId'],
      acknowledgedAgentsByPaneKey: AppState['acknowledgedAgentsByPaneKey'],
      activityClearedAtByPaneKey: AppState['activityClearedAtByPaneKey'],
      // Closing a tab can drop a pane's row without a status write.
      _rowOwnersRevision: number,
      orchestrationByPaneKey: Record<string, AgentStatusOrchestrationContext>
    ) =>
      countActivityUnread({
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        migrationUnsupportedByPtyId,
        acknowledgedAgentsByPaneKey,
        activityClearedAtByPaneKey,
        orchestrationByPaneKey
      })
  )
  return (state) =>
    select(
      state,
      state.migrationUnsupportedByPtyId,
      state.acknowledgedAgentsByPaneKey,
      state.activityClearedAtByPaneKey,
      state.agentStatusByPaneKey.projection.rowOwnersRevision(),
      // Cached by its inputs, so unrelated writes pass the same map.
      selectVisibleAgentOrchestration(state)
    )
}

export function useActivityUnreadCount(): number {
  const [selectActivityUnreadCount] = useState(createActivityUnreadCountSelector)
  return useAppStore(selectActivityUnreadCount)
}
