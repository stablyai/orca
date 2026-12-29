import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { captureTerminalSurfaceIdentity } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { useAppStore } from '@/store'
import {
  structuredAgentSessionFocusOwner,
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveStructuredSessionHostTabId } from '@/runtime/native-chat/tab-retirement/structured-agent-session-host-tab-retirement'
import { resolveHostSessionTabIdForWebSessionTab } from '@/runtime/web-session-tabs-sync/identity/tracking-mappings'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { SavedThread } from './thread-record'
import { placeholderTabId } from './unified/thread-archive-rule'

export function mappedChatTabId(target: RuntimeClientTarget, worktreeId: string, tabId: string) {
  const { environmentId } = structuredAgentSessionFocusOwner(target)
  // A server layout can name the tab without a web-session mapping.
  return (
    resolveHostSessionTabIdForWebSessionTab({ environmentId, worktreeId, tabId }) ??
    serverLayoutApplyRoute(environmentId, worktreeId)?.serverTabId(tabId)
  )
}

/** A reopened chat can retain its local tab ID while the host gives it a new one. */
export function threadChatSurface(
  { workspace, host, chat }: SavedThread,
  target: RuntimeClientTarget
) {
  const state = useAppStore.getState()
  const tab = state.unifiedTabsByWorktree[workspace]?.find(
    (item) =>
      item.contentType === 'agent-session' &&
      item.entityId === chat &&
      structuredAgentSessionOwnerForTab(state, item) === host
  )
  if (!tab) {
    return null
  }
  const mapped = mappedChatTabId(target, workspace, tab.id)
  return {
    tabId: tab.id,
    createdAt: tab.createdAt,
    hostTabId: resolveStructuredSessionHostTabId(tab.entityId, mapped ?? tab.id)
  }
}

/** The tab or split present when the user opened the menu or chose Done. */
export function threadSurface(paneKey: string, record: SavedThread) {
  if (record.chat) {
    const target = structuredAgentSessionTargetForHost(record.host)
    const chat = target && threadChatSurface(record, target)
    return chat && { ...chat, ptyId: null }
  }
  const state = useAppStore.getState()
  const pane = parsePaneKey(paneKey)
  if (pane) {
    return captureTerminalSurfaceIdentity(state, record.workspace, pane.tabId, pane.leafId)
  }
  const tabId = placeholderTabId(paneKey)
  const tab = tabId && state.tabsByWorktree[record.workspace]?.find((item) => item.id === tabId)
  return tab
    ? {
        tabId: tab.id,
        createdAt: tab.createdAt,
        generation: tab.generation,
        ptyId: tab.ptyId,
        operation: tab.agentLaunchPane?.operationId
      }
    : null
}
