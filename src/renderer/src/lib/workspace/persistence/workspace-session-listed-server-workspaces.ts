// A server workspace never opened here shows only as frame-drawn terminal rows; the server keeps
// its layout, so this window saves nothing of it until it is opened.

import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  hasListedServerWorkspaces,
  isListedServerWorkspace
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-listed-server-workspace-set'

export function withoutListedServerWorkspaces(
  payload: WorkspaceSessionState
): WorkspaceSessionState {
  if (!hasListedServerWorkspaces() || !payload.tabsByWorktree) {
    return payload
  }
  const listedKeys = Object.keys(payload.tabsByWorktree).filter(isListedServerWorkspace)
  if (listedKeys.length === 0) {
    return payload
  }
  const tabsByWorktree = { ...payload.tabsByWorktree }
  const tabIds = new Set<string>()
  for (const key of listedKeys) {
    for (const tab of tabsByWorktree[key] ?? []) {
      tabIds.add(tab.id)
    }
    delete tabsByWorktree[key]
  }
  const withoutTabs = <T>(record: Record<string, T> | undefined): Record<string, T> | undefined =>
    record && Object.fromEntries(Object.entries(record).filter(([tabId]) => !tabIds.has(tabId)))
  return {
    ...payload,
    tabsByWorktree,
    ...(payload.terminalLayoutsByTabId
      ? { terminalLayoutsByTabId: withoutTabs(payload.terminalLayoutsByTabId) }
      : {}),
    ...(payload.localOnlyScrollbackByTabId
      ? { localOnlyScrollbackByTabId: withoutTabs(payload.localOnlyScrollbackByTabId) }
      : {}),
    ...(payload.activeWorktreeIdsOnShutdown
      ? {
          activeWorktreeIdsOnShutdown: payload.activeWorktreeIdsOnShutdown.filter(
            (worktreeId) => !isListedServerWorkspace(worktreeId)
          )
        }
      : {})
  }
}
