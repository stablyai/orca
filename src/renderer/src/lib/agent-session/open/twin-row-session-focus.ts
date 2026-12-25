// When a session is already open in a paired/share twin of the target folder workspace,
// switch to that row and focus its existing tab rather than opening a duplicate tab id.
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { useAppStore } from '@/store'
import { rawFolderWorkspaceIdOf } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/** The tab `sessionId` is open in, and its row, when only a paired/share twin of `targetWorkspaceId` has it. */
export function findOpenSessionInTwinRow(
  targetWorkspaceId: string,
  sessionId: string
): { worktreeId: string; tab: Tab } | null {
  const targetScope = parseWorkspaceKey(targetWorkspaceId)
  if (targetScope?.type !== 'folder') {
    return null
  }
  const targetRawId = rawFolderWorkspaceIdOf(targetScope.folderWorkspaceId)
  const state = useAppStore.getState()
  const findSession = (tabs: (typeof state.unifiedTabsByWorktree)[string] | undefined) =>
    tabs?.find((tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId)
  if (findSession(state.unifiedTabsByWorktree[targetWorkspaceId])) {
    return null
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
    const tab = findSession(tabs)
    if (tab) {
      return { worktreeId, tab }
    }
  }
  return null
}

/** Switches to and focuses `sessionId` if it is already open in a paired/share twin of `targetWorkspaceId`. */
export function focusOpenSessionInTwinRow(targetWorkspaceId: string, sessionId: string): boolean {
  const existing = findOpenSessionInTwinRow(targetWorkspaceId, sessionId)
  if (!existing) {
    return false
  }
  const { worktreeId, tab } = existing
  const state = useAppStore.getState()
  state.setActiveView('terminal')
  state.setActiveWorktree(worktreeId, tab.executionHostId ?? undefined)
  state.focusGroup(worktreeId, tab.groupId)
  state.activateTab(tab.id)
  state.setActiveTabType('agent-session', worktreeId)
  requestNativeChatComposerFocus(tab.id, { revealDraft: true })
  return true
}
