import { useCallback, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { resolveHostSessionTabIdForWebSessionTab } from '@/runtime/web-session-tabs-sync/identity/tracking-mappings'
import { subscribeHostSessionTabMappings } from '@/runtime/web-session-tabs-sync/state'
import { resolveStructuredSessionHostTabId } from '@/runtime/native-chat/tab-retirement/structured-agent-session-host-tab-retirement'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import {
  structuredAgentSessionFocusOwner,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import type { SavedThread } from './thread-record'

type ChatTabs = ActivityThreadSnapshot['storeData']['structuredTabs']

export function findChatTab(row: SavedThread, tabs: ChatTabs) {
  return tabs.find(
    (tab) =>
      tab.entityId === row.chat &&
      tab.worktreeId === row.workspace &&
      (!tab.executionHostId || tab.executionHostId === row.host)
  )
}

/** A host lists a chat under one tab, so listing another one means the tab being stopped is gone. */
function isStopSettled(row: SavedThread, saved: SavedThread | undefined, tabs: ChatTabs) {
  if (saved?.pendingClose?.kind !== 'chat') {
    return false
  }
  const tab = findChatTab(row, tabs)
  const target = structuredAgentSessionTargetForHost(row.host)
  if (!tab || !target) {
    return false
  }
  const { environmentId } = structuredAgentSessionFocusOwner(target)
  const address = { environmentId, worktreeId: row.workspace, tabId: tab.id }
  // Workspaces drawn from a server's layout frames record no mapping; the frames name the tab.
  const hostTabId =
    resolveHostSessionTabIdForWebSessionTab(address) ??
    serverLayoutApplyRoute(environmentId, row.workspace)?.serverTabId(tab.id)
  // Without either, the host has not confirmed the tab yet.
  return (
    !!hostTabId &&
    resolveStructuredSessionHostTabId(tab.entityId, hostTabId) !== saved.pendingClose.tabId
  )
}

export function useSettledChatStops(
  snapshots: readonly { row: SavedThread | null }[],
  base: ReadonlyMap<string, SavedThread>,
  recent: ReadonlyMap<string, SavedThread>,
  tabs: ChatTabs
): string[] {
  const read = useShallow(() =>
    snapshots.flatMap(({ row }) =>
      row && isStopSettled(row, recent.get(row.key) ?? base.get(row.key), tabs) ? [row.key] : []
    )
  )
  return useSyncExternalStore(
    subscribeHostSessionTabMappings,
    useCallback(() => read(undefined), [read])
  )
}
