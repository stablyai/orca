import { useCallback } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  completionPaneKeysByTabId,
  workspaceMarkerTabs
} from '@/store/slices/workspace-attention/workspace-live-markers'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

const BOT_UNREAD_COUNT_KEYS = [
  'unreadAgentCompletionPanes',
  'unreadMarkersReadElsewhere',
  'tabsByWorktree',
  'unifiedTabsByWorktree'
] as const

type UnreadCountState = Readonly<Pick<AppState, (typeof BOT_UNREAD_COUNT_KEYS)[number]>>

/** Completion markers on this workspace that still hold its unread flag. Not a second counter. */
export function countBotUnreadResults(
  state: UnreadCountState,
  workspaceId: string,
  hostId: ExecutionHostId
): number {
  const completions = state.unreadAgentCompletionPanes
  const byTab = completionPaneKeysByTabId(completions)
  const readHere = composeWorktreeHostIdentity(hostId, workspaceId)
  const keys = new Set<string>()
  for (const tab of workspaceMarkerTabs(state, workspaceId)) {
    const owned =
      tab.sessionId === null
        ? (byTab.get(tab.id) ?? [])
        : completions[chatPaneKey(tab.sessionId)]
          ? [chatPaneKey(tab.sessionId)]
          : []
    for (const key of owned) {
      keys.add(key)
    }
  }
  let count = 0
  for (const key of keys) {
    if (!state.unreadMarkersReadElsewhere[key]?.has(readHere)) {
      count += 1
    }
  }
  return count
}

/** Itemized unread results for a bot home. Paused when the row is not unread. */
export function useBotUnreadResultCount(
  workspaceId: string | null,
  hostId: ExecutionHostId
): number {
  const select = useCallback(
    (state: UnreadCountState) =>
      workspaceId === null ? 0 : countBotUnreadResults(state, workspaceId, hostId),
    [workspaceId, hostId]
  )
  return useAppStoreFieldsWhen(workspaceId !== null, BOT_UNREAD_COUNT_KEYS, select, 0)
}
