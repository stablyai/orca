import type { RuntimeMobileSessionSnapshotTab } from '../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

/** The tab a workspace's focused group shows, as far as `activeAgent` cares. */
export type PluginFocusedTab =
  | { kind: 'terminal'; tabId: string; leafId: string | null }
  | { kind: 'chat'; sessionId: string; agent: string | null }

type FocusedTabSession = Pick<
  WorkspaceSessionState,
  'activeGroupIdByWorktree' | 'tabGroups' | 'unifiedTabs' | 'terminalLayoutsByTabId'
>

/**
 * The focused tab of one workspace in a stored session: `undefined` when the session says nothing
 * about the workspace, `null` when its focused tab is an editor, browser or none at all.
 * Why the stored session, not a live snapshot: it is what names the focused workspace, so both
 * move together, and a paired host's workspace has it in its own partition.
 */
export function resolvePluginFocusedTab(
  session: FocusedTabSession | null | undefined,
  workspaceKeys: readonly string[]
): PluginFocusedTab | null | undefined {
  for (const key of workspaceKeys) {
    const groups = session?.tabGroups?.[key]
    const tabs = session?.unifiedTabs?.[key]
    if (!groups || !tabs) {
      continue
    }
    const focusedId = session?.activeGroupIdByWorktree?.[key]
    const group = groups.find((candidate) => candidate.id === focusedId) ?? groups[0]
    const tab = group?.activeTabId
      ? tabs.find((candidate) => candidate.id === group.activeTabId)
      : null
    if (!tab) {
      return null
    }
    if (tab.contentType === 'agent-session') {
      return { kind: 'chat', sessionId: tab.entityId, agent: tab.agentSessionAgent ?? null }
    }
    if (tab.contentType === 'terminal') {
      return {
        kind: 'terminal',
        tabId: tab.entityId,
        leafId: session?.terminalLayoutsByTabId?.[tab.entityId]?.activeLeafId ?? null
      }
    }
    return null
  }
  return undefined
}

/** A live published row as a focused tab; null for an editor or browser row or none. */
export function focusedTabOfLiveRow(
  row: RuntimeMobileSessionSnapshotTab | null | undefined
): PluginFocusedTab | null | undefined {
  if (!row) {
    return row
  }
  if (row.type === 'terminal') {
    return { kind: 'terminal', tabId: row.parentTabId, leafId: row.leafId }
  }
  return row.type === 'agent-session'
    ? { kind: 'chat', sessionId: row.sessionId, agent: row.agent }
    : null
}
