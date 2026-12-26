// When a session is already open in a paired/share twin of the target folder workspace,
// switch to that row and focus its existing tab rather than opening a duplicate tab id.
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { useAppStore } from '@/store'
import { rawFolderWorkspaceIdOf } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

/** Switches to and focuses `sessionId` if it is already open in a paired/share twin of `targetWorkspaceId`. */
export function focusOpenSessionInTwinRow(
  targetWorkspaceId: string,
  sessionId: string,
  automatic = false
): boolean {
  const targetScope = parseWorkspaceKey(targetWorkspaceId)
  if (targetScope?.type !== 'folder') {
    return false
  }
  const targetRawId = rawFolderWorkspaceIdOf(targetScope.folderWorkspaceId)
  const state = useAppStore.getState()
  const findSession = (tabs: (typeof state.unifiedTabsByWorktree)[string] | undefined) =>
    tabs?.find((tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId)
  if (findSession(state.unifiedTabsByWorktree[targetWorkspaceId])) {
    return false
  }
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    if (worktreeId === targetWorkspaceId) {
      continue
    }
    const otherScope = parseWorkspaceKey(worktreeId)
    if (
      otherScope?.type !== 'folder' ||
      rawFolderWorkspaceIdOf(otherScope.folderWorkspaceId) !== targetRawId
    ) {
      continue
    }
    const existing = findSession(tabs)
    if (!existing) {
      continue
    }
    if (!automatic) {
      noteUserWorkspaceSwitch(worktreeId)
    }
    state.setActiveView('terminal')
    state.setActiveWorktree(worktreeId, existing.executionHostId ?? undefined)
    state.focusGroup(worktreeId, existing.groupId)
    state.activateTab(existing.id)
    state.setActiveTabType('agent-session', worktreeId)
    requestNativeChatComposerFocus(existing.id, { revealDraft: true })
    return true
  }
  return false
}
