import { useCallback, useMemo, useSyncExternalStore } from 'react'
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
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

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
function isStopSettled(row: SavedThread, tab: ChatTabs[number]) {
  if (row.pendingClose?.kind !== 'chat') {
    return false
  }
  const target = structuredAgentSessionTargetForHost(row.host)
  if (!target) {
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
    resolveStructuredSessionHostTabId(tab.entityId, hostTabId) !== row.pendingClose.tabId
  )
}

const noStops: string[] = []
export function useSettledChatStops(
  pendingChats: readonly SavedThread[],
  recent: ReadonlyMap<string, SavedThread>,
  tabs: ChatTabs
): string[] {
  // Stops start in saved history. The live overlay can carry or clear them.
  const watched = useMemo(() => {
    const result: { row: SavedThread; tab: ChatTabs[number] }[] = []
    for (const saved of pendingChats) {
      const row = recent.get(saved.key) ?? saved
      if (row.pendingClose?.kind === 'chat') {
        const tab = findChatTab(row, tabs)
        if (tab) {
          result.push({ row, tab })
        }
      }
    }
    return result
  }, [pendingChats, recent, tabs])
  const read = useShallow(() => {
    if (!watched.length) {
      return noStops
    }
    const settled: string[] = []
    for (const { row, tab } of watched) {
      if (isStopSettled(row, tab)) {
        settled.push(row.key)
      }
    }
    return settled
  })
  return useSyncExternalStore(
    watched.length ? subscribeHostSessionTabMappings : subscribeToNothing,
    useCallback(() => read(undefined), [read])
  )
}
