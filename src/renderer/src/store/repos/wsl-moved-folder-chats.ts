/**
 * A moved folder workspace has one key on both computers, so its bucket holds the host's tabs and
 * the chats that stayed here. Each chat's own `executionHostId` tells them apart.
 */
import type { AppState } from '../types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { filterWorkspaceSessionTabs } from '../../../../shared/workspace-session/workspace-session-tab-filter'
import { DESKTOP_CREATED_SERVER_TAB_HOLDS } from '../workspace-layout/frames/desktop-created-server-tabs'
import {
  eitherHeld,
  type HeldDrawnTabs
} from '../workspace-layout/frames/workspace-layout-frame-held-tabs'

type ChatTabOwner = Pick<Tab, 'id'> & Partial<Pick<Tab, 'contentType' | 'executionHostId'>>
type MovedProjects = Pick<AppState, 'wslMovedProjects'>

/** True for a chat running on this computer, in a folder workspace a WSL host now owns. */
export function isWslMovedFolderChat(
  projects: AppState['wslMovedProjects'] | undefined,
  workspaceKey: string,
  tab: ChatTabOwner
): boolean {
  if (
    !projects?.length ||
    tab.contentType !== 'agent-session' ||
    tab.executionHostId !== LOCAL_EXECUTION_HOST_ID
  ) {
    return false
  }
  const scope = parseWorkspaceKey(workspaceKey)
  return (
    scope?.type === 'folder' &&
    projects.some(({ kind, id }) => kind === 'folder' && id === scope.folderWorkspaceId)
  )
}

export function holdsWslMovedFolderChat(
  state: {
    wslMovedProjects?: AppState['wslMovedProjects']
    unifiedTabsByWorktree?: Readonly<Record<string, readonly ChatTabOwner[]>>
  },
  workspaceKey: string
): boolean {
  return (
    Boolean(state.wslMovedProjects?.length) &&
    (state.unifiedTabsByWorktree?.[workspaceKey] ?? []).some((tab) =>
      isWslMovedFolderChat(state.wslMovedProjects, workspaceKey, tab)
    )
  )
}

/** Tabs a server's frames never list, kept as the window draws them: its own new ones and these chats. */
export function heldServerTabs(
  getState: () => MovedProjects & Pick<AppState, 'unifiedTabsByWorktree'>
): HeldDrawnTabs {
  const isHeld = (workspace: string, id: string): boolean => {
    const { wslMovedProjects, unifiedTabsByWorktree } = getState()
    return (
      wslMovedProjects.length > 0 &&
      (unifiedTabsByWorktree[workspace] ?? []).some(
        (tab) =>
          (tab.id === id || tab.entityId === id) &&
          isWslMovedFolderChat(wslMovedProjects, workspace, tab)
      )
    )
  }
  return eitherHeld(DESKTOP_CREATED_SERVER_TAB_HOLDS, {
    isTabHeld: isHeld,
    isGroupLayoutHeld: () => false,
    keepsInMainGroups: isHeld
  })
}

/** Leaves this computer's chats out of a host's partition about to be saved: only the local one holds them. */
export function dropWslMovedFolderChats(
  slice: WorkspaceSessionState,
  projects: AppState['wslMovedProjects']
): void {
  Object.assign(
    slice,
    filterWorkspaceSessionTabs(slice, (owner, tab) => !isWslMovedFolderChat(projects, owner, tab))
  )
}

type DrawnTabs = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'layoutByWorktree' | 'activeGroupIdByWorktree'
>

/** The workspace's tab bar as this window draws it now, in the form a hydration takes. */
export function drawnTabsSession(state: DrawnTabs, workspaceKey: string): WorkspaceSessionState {
  const layout = state.layoutByWorktree[workspaceKey]
  return {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: { [workspaceKey]: state.unifiedTabsByWorktree[workspaceKey] ?? [] },
    tabGroups: { [workspaceKey]: state.groupsByWorktree[workspaceKey] ?? [] },
    ...(layout ? { tabGroupLayouts: { [workspaceKey]: layout } } : {}),
    activeGroupIdByWorktree: state.activeGroupIdByWorktree
  }
}

/** The workspace's saved tabs with only its kept chats, to show again once the host's copy is deleted. */
export function wslMovedFolderChatSession(
  state: MovedProjects & DrawnTabs,
  workspaceKey: string
): WorkspaceSessionState | null {
  if (!holdsWslMovedFolderChat(state, workspaceKey)) {
    return null
  }
  return filterWorkspaceSessionTabs(drawnTabsSession(state, workspaceKey), (owner, tab) =>
    isWslMovedFolderChat(state.wslMovedProjects, owner, tab)
  )
}
