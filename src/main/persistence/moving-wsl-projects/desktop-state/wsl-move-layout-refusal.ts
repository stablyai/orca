/**
 * A moved project's saved layout stays as the move left it, so a change to it is refused. Its
 * native chats still run on this computer: closing one there is saved, or its tab would be back
 * after every restart.
 */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  isWslMoveWorkspaceHostOwned,
  isWslMoveWorkspaceSessionFrozen
} from '../quiescence/wsl-move-scope-guard'

export function isWslMoveChatTabChangeRefused(workspaceId: string, isClose: boolean): boolean {
  return (
    isWslMoveWorkspaceSessionFrozen(workspaceId) &&
    !(isClose && isWslMoveWorkspaceHostOwned(workspaceId))
  )
}

export function isWslMoveLayoutCommandRefused(
  command: LayoutCommand,
  store: {
    getWorkspaceSession?: (hostId: typeof LOCAL_EXECUTION_HOST_ID) => WorkspaceSessionState
  }
): boolean {
  // Refuse a dropped target write before source gives up its tab.
  if (
    command.type === 'moveTabToWorkspace' &&
    isWslMoveWorkspaceSessionFrozen(command.toWorkspace)
  ) {
    return true
  }
  if (!isWslMoveWorkspaceSessionFrozen(command.workspace)) {
    return false
  }
  const closing = command.type === 'closeTabs' ? new Set(command.tabIds) : null
  const closed = closing
    ? (
        store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID).unifiedTabs?.[command.workspace] ?? []
      ).filter((tab) => closing.has(tab.id))
    : []
  const closesChats =
    closed.length > 0 && closed.every(({ contentType }) => contentType === 'agent-session')
  return isWslMoveChatTabChangeRefused(command.workspace, closesChats)
}
