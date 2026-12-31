import { canToggleBotPageChatPaneShortcut } from '#shared/bots/layout/bot-page-layout'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import {
  isPersonWorkspaceKey,
  physicalWorkspaceOf
} from '#shared/workspace/identity/person-workspace-key'
import { readBotsEnabled } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { isBotPage } from '@/lib/bots/workspaces/bot-workspace'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { readSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { isTabWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { canShowRightSidebarForView } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import type { AppState } from '@/store/types'

/** Returns the active bot/group physical workspace key when the chat-pane toggle shortcut may fire. */
export function resolveBotPageChatPaneShortcutTarget(params: {
  activeView: AppState['activeView']
  workspaceChromeActive: boolean
  activeWorktreeId: string | null
}): string | null {
  if (isTabWindow() || !params.activeWorktreeId || isPersonWorkspaceKey(params.activeWorktreeId)) {
    return null
  }
  const workspaceKey = physicalWorkspaceOf(params.activeWorktreeId)
  const store = useAppStore.getState()
  const isBotOrGroupPage =
    readBotsEnabled() &&
    (isBotPage(workspaceKey) || botOfHomeWorkspace(readBotGroups(), workspaceKey) !== null)
  const hasOpenSidePane =
    store.rightSidebarOpen &&
    canShowRightSidebarForView(params.activeView) &&
    !selectPendingCreationShown(store) &&
    readSharedBotPendingOpen() === null
  const allowed = canToggleBotPageChatPaneShortcut({
    isBotPage: isBotOrGroupPage,
    workspaceChromeActive: params.workspaceChromeActive,
    hasOpenSidePane,
    hasModalOverlay: hasVisibleOverlay()
  })
  return allowed ? workspaceKey : null
}
