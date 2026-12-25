import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  changedRelayKeys,
  forgetDesktopRelayKeys
} from '../../../../shared/workspace-session/desktop-relay-ownership'

/** Remote session IDs live outside the layout model and must follow the remaining pane after close. */
export function followRemoteSessionAfterPaneClose(
  command: LayoutCommand,
  stored: WorkspaceSessionState,
  written: WorkspaceSessionState
): WorkspaceSessionState {
  if (command.type !== 'closePane') {
    return written
  }
  const closedPtyId = stored.terminalLayoutsByTabId[command.tabId]?.ptyIdsByLeafId?.[command.leafId]
  const remoteSessionIds = written.remoteSessionIdsByTabId
  if (!closedPtyId || remoteSessionIds?.[command.tabId] !== closedPtyId) {
    return written
  }
  const layout = written.terminalLayoutsByTabId[command.tabId]
  const next = { ...remoteSessionIds }
  const remaining =
    layout?.ptyIdsByLeafId?.[layout.activeLeafId ?? ''] ??
    Object.values(layout?.ptyIdsByLeafId ?? {})[0]
  if (remaining) {
    next[command.tabId] = remaining
  } else {
    delete next[command.tabId]
  }
  return {
    ...forgetDesktopRelayKeys(written, changedRelayKeys(remoteSessionIds, next, [command.tabId])),
    remoteSessionIdsByTabId: next
  }
}

/** Detached panes carry their remote session ID without displacing a target's primary binding. */
export function followRemoteSessionAfterPaneDetach(
  command: LayoutCommand,
  stored: WorkspaceSessionState,
  written: WorkspaceSessionState
): WorkspaceSessionState {
  if (command.type !== 'movePaneToNewTab' && command.type !== 'movePaneToTab') {
    return written
  }
  const entityId = (id: string) =>
    stored.unifiedTabs?.[command.workspace]?.find((tab) => tab.id === id)?.entityId ?? id
  const targetTabId =
    command.type === 'movePaneToTab' ? entityId(command.targetTabId) : command.windowDetach?.tabId
  const remoteSessionIds = stored.remoteSessionIdsByTabId
  if (!targetTabId || !remoteSessionIds) {
    return written
  }
  const sourceTabId = entityId(command.tabId)
  const ptyId = written.terminalLayoutsByTabId[targetTabId]?.ptyIdsByLeafId?.[command.leafId]
  if (!ptyId || remoteSessionIds[sourceTabId] !== ptyId) {
    return written
  }
  const remaining = Object.values(
    written.terminalLayoutsByTabId[sourceTabId]?.ptyIdsByLeafId ?? {}
  )[0]
  const next = { ...written.remoteSessionIdsByTabId }
  next[targetTabId] ??= ptyId
  if (remaining) {
    next[sourceTabId] = remaining
  } else {
    delete next[sourceTabId]
  }
  return {
    ...forgetDesktopRelayKeys(
      written,
      changedRelayKeys(remoteSessionIds, next, [targetTabId, sourceTabId])
    ),
    remoteSessionIdsByTabId: next
  }
}
