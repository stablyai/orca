/** The chats a move left on this computer: how many a distro has, and the way to them. */
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectWslMovedChatWorkspaces } from '@/store/repos/wsl-moved-projects'
import { selectProjectsListed } from '@/components/sidebar/sidebar-section-visibility'
import { selectWorkspaceListShown } from '@/components/app-rail/app-rail-layout'
import { activateWslMovedWorkspace } from '@/lib/workspace/activation/wsl-moved-chat-activation'
import { PROJECTS_SECTION_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { selectStableWslMovedTabs } from './wsl-moved-section-tabs'

function keptChats(state: AppState, distro: string): { key: string; id: string }[] {
  if (state.wslMovedProjects.length === 0) {
    return []
  }
  const tabs = selectStableWslMovedTabs(state.wslMovedProjects, state.unifiedTabsByWorktree)
  return selectWslMovedChatWorkspaces(state, tabs)
    .filter(({ project }) => project.distro.toLowerCase() === distro.toLowerCase())
    .flatMap(({ workspaces }) =>
      workspaces.flatMap(({ key, chats }) => chats.map(({ id }) => ({ key, id })))
    )
}

/** At most 2: the notice only tells one chat from several, and names no number. */
export function wslMoveKeptChatCount(distro: string): number {
  return Math.min(keptChats(useAppStore.getState(), distro).length, 2)
}

/** Shows the sidebar's "Moved to WSL hosts" section, opened, whatever hides it now. */
export function showWslMoveKeptChats(distro: string): void {
  const state = useAppStore.getState()
  if (!selectProjectsListed(state)) {
    // Projects is turned off in Settings, and the section with it, so a chat opens instead.
    const [chat] = keptChats(state, distro)
    if (chat) {
      activateWslMovedWorkspace(chat.key, chat.id)
    }
    return
  }
  if (!selectWorkspaceListShown({ ...state, sidebarOpen: true })) {
    state.setActiveView('terminal')
  }
  state.setSidebarOpen(true)
  state.setSidebarBody('workspaces')
  if (state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)) {
    state.toggleCollapsedGroup(PROJECTS_SECTION_GROUP_KEY)
  }
  state.setWslMovedSectionCollapsed(false)
}
