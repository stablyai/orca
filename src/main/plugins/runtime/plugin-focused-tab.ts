import type { RuntimeMobileSessionSnapshotTab } from '../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientTabSelection } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { lastSeenTabSelection } from '../../runtime/workspace-layout/last-seen-tab-selection'

/** The tab a workspace's focused group shows, as far as `activeAgent` cares. */
export type PluginFocusedTab =
  | { kind: 'terminal'; tabId: string; leafId: string | null; ambiguousSplit?: true }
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

/** The focused tab of a `layout.remoteClient.v1` paired workspace from its live layout and selection. */
export function resolvePluginFocusedTabFromPublishedLayout(
  layout: PublishedWorkspaceLayout | undefined,
  selection: PureClientTabSelection | undefined
): PluginFocusedTab | null | undefined {
  if (!layout) {
    return undefined
  }
  const { shown } = lastSeenTabSelection(layout, selection)
  if (!shown) {
    return null
  }
  const tab = layout.tabs.find(
    (candidate) =>
      candidate.id === shown.tabId ||
      (shown.type === 'terminal' &&
        candidate.kind === 'terminal' &&
        candidate.entityId === shown.tabId)
  )
  if (!tab) {
    return null
  }
  if (tab.kind === 'agent-session') {
    return { kind: 'chat', sessionId: tab.entityId, agent: tab.agentSessionAgent ?? null }
  }
  if (tab.kind === 'terminal') {
    const panes = tab.terminal?.panes ?? []
    return {
      kind: 'terminal',
      tabId: tab.entityId,
      leafId: panes.length === 1 ? panes[0].leafId : null,
      ...(panes.length > 1 ? { ambiguousSplit: true as const } : {})
    }
  }
  return null
}
