import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { workspaceRefForRenderer } from '@/lib/workspace/ownership/window-ownership-client'
import { notifyBlockedFolderWorkspacePath } from '@/lib/workspace/paths/folder-workspace-path-status'
import type { WindowRefusalCode } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { drawWorkspaceFromNextFrame } from '@/runtime/workspace-layout/frames/workspace-layout-frame-drawn-workspaces'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { captureWorkspaceEmptiedReaction } from '@/lib/workspace/tabs/close/workspace-emptied-reaction'
import { useAppStore } from '@/store/index'
import { selectStartPageShown, shownStartPage } from '@/store/slices/ui/start-page-state'
import type { AppState } from '@/store/types'
import { isTabUnplacedByServerFrames } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import { chatPaneAddressTabId } from '#shared/agent-session/view/chat-pane-address'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import type { TabWorkspaceSpot } from '#shared/window-ownership/window-ownership-contracts'
import { WHOLE_TAB_KINDS } from '#shared/workspace-layout/commands/workspace-layout-whole-tab-move'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { blockedFolderWorkspace } from './folder-workspace-taking-tabs'
import { moveEditorTabToWorkspace } from './move-editor-tab-to-workspace'
import { noteTabSentToOtherWindow } from './tabs-sent-to-other-windows'

export type TabMoveFailure = WindowRefusalCode | 'unsaved_elsewhere' | 'already_open'

function findTab(state: AppState, worktreeId: string, tabId: string): Tab | undefined {
  return state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
}

/** The workspace a tab would leave; null for one that belongs to it, as a diff or a bot's Home does. */
export function workspaceTabCanLeave(worktreeId: string, tabId: string): WindowWorkspaceRef | null {
  const state = useAppStore.getState()
  const tab = findTab(state, worktreeId, tabId)
  if (
    !tab ||
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    !(tab.contentType === 'editor' || WHOLE_TAB_KINDS.has(tab.contentType)) ||
    isBotChatTab(tab, state) ||
    isTabUnplacedByServerFrames(worktreeId, tabId)
  ) {
    return null
  }
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  if (environmentId && !serverLayoutApplyRoute(environmentId, worktreeId)?.movesTabsToWorkspaces) {
    return null
  }
  const hostId = getResolvedExecutionHostIdForWorktree(state, worktreeId)
  return hostId ? workspaceRefForRenderer(worktreeId, hostId) : null
}

function failureText(code: TabMoveFailure): string {
  if (code === 'tab_busy') {
    return translate('tabMove.busy', 'This tab is still starting. Try again in a moment.')
  }
  if (code === 'tab_stays') {
    return translate('tabMove.stays', 'This tab belongs to its workspace.')
  }
  if (code === 'unsaved_elsewhere') {
    return translate('tabMove.unsaved', 'Save this file before moving it to another window.')
  }
  if (code === 'already_open') {
    return translate('tabMove.alreadyOpen', 'This file is already open in that workspace.')
  }
  return translate('tabMove.failed', 'Could not move the tab to that workspace.')
}

export function sayOtherHost(): void {
  toast.error(
    translate('tabMove.otherHost', 'Tabs can only move between workspaces on the same host.')
  )
}

function sendWholeTab(
  worktreeId: string,
  tab: Tab,
  { workspaceKey, hostId: _host, ...place }: TabWorkspaceSpot
): Promise<{ tabId: string } | { failed: TabMoveFailure }> {
  return new Promise((resolve) => {
    const failed = (code: TabMoveFailure): void => resolve({ failed: code })
    const sent = sendLayoutCommandToOwner(
      worktreeId,
      {
        type: 'moveTabToWorkspace',
        toWorkspace: workspaceKey,
        tabs: [{ tabId: tab.id, newTabId: tab.id, newEntityId: tab.entityId }],
        ...place
      },
      {
        apply: (result) => resolve({ tabId: result.tabId ?? tab.id }),
        asToday: () => failed('host_not_owned'),
        refused: failed
      }
    )
    if (!sent) {
      failed('host_not_owned')
    }
  })
}

/** Moves a tab to where it was let go, or was sent from its menu, and shows it there. */
export async function moveTabToWorkspace(
  worktreeId: string,
  tabId: string,
  spot: TabWorkspaceSpot,
  inOtherWindow: boolean,
  /** Raises the other window. A drag keeps this window's focus instead. */
  focusOtherWindow = false
): Promise<boolean> {
  const state = useAppStore.getState()
  const tab = findTab(state, worktreeId, tabId)
  if (!tab || !workspaceTabCanLeave(worktreeId, tabId)) {
    toast.error(failureText(tab ? 'tab_stays' : 'tab_not_found'))
    return false
  }
  const workspace = { hostId: spot.hostId, workspaceKey: spot.workspaceKey }
  const blocked = blockedFolderWorkspace(state, workspace)
  if (blocked) {
    notifyBlockedFolderWorkspacePath(blocked.status, blocked.folderPath)
    return false
  }
  const isStillHere = watchForLeaving(state, spot.workspaceKey)
  drawWorkspaceFromNextFrame(workspace)
  const moved =
    tab.contentType === 'editor'
      ? await moveEditorTabToWorkspace(tab, spot, inOtherWindow)
      : await sendWholeTab(worktreeId, tab, spot)
  if ('failed' in moved) {
    toast.error(failureText(moved.failed))
    return false
  }
  if (inOtherWindow && tab.contentType !== 'editor') {
    noteTabSentToOtherWindow(
      tab.contentType === 'agent-session' ? chatPaneAddressTabId(tab.entityId) : tab.entityId,
      spot.workspaceKey
    )
  }
  if (inOtherWindow || isStillHere()) {
    showMovedTab(workspace, moved.tabId, inOtherWindow, focusOtherWindow)
  }
  // After the tab shows: a workspace that lost its last tab would show the start page in between.
  captureWorkspaceEmptiedReaction(worktreeId)()
  return true
}

/** False once the user went anywhere but the workspace the tab goes to. */
function watchForLeaving(before: AppState, targetKey: string): () => boolean {
  const selection = captureWorkspaceSelection(before)
  const page = shownStartPage(before.startPages)?.id
  return () => {
    const now = useAppStore.getState()
    return (
      (now.activeWorktreeId === targetKey &&
        now.activeView === 'terminal' &&
        !selectStartPageShown(now)) ||
      (isWorkspaceSelected(now, selection) &&
        now.activeView === before.activeView &&
        shownStartPage(now.startPages)?.id === page)
    )
  }
}

function showMovedTab(
  workspace: WindowWorkspaceRef,
  tabId: string,
  inOtherWindow: boolean,
  focusOtherWindow: boolean
): void {
  const { hostId, workspaceKey } = workspace
  const tab = findTab(useAppStore.getState(), workspaceKey, tabId)
  if (inOtherWindow || !tab) {
    // Another window draws it, a tab window of this workspace included.
    void window.api?.ownership?.select(workspace, {
      focus: inOtherWindow && focusOtherWindow,
      tabId,
      providesInitialSurface: true
    })
    return
  }
  const opened = activateAndRevealWorkspace(workspaceKey, {
    executionHostId: hostId,
    // The tab is all a workspace opened for it gets.
    providesInitialSurface: true
  })
  if (!opened) {
    return
  }
  if (tab.contentType === 'agent-session') {
    activateStructuredAgentSessionTab({ worktreeId: workspaceKey, tabId })
    return
  }
  const { focusGroup, activateTab } = useAppStore.getState()
  focusGroup(workspaceKey, tab.groupId)
  activateTab(tabId, { worktreeId: workspaceKey })
  if (tab.contentType === 'terminal') {
    const layout = useAppStore.getState().terminalLayoutsByTabId[tab.entityId]
    focusTerminalTabSurface(tab.entityId, layout?.activeLeafId)
  }
}
