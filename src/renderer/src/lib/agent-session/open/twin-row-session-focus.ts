// When a session is already open in a paired/share twin of the target folder workspace,
// switch to that row and focus its existing tab rather than opening a duplicate tab id.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { useAppStore } from '@/store'
import { rawFolderWorkspaceIdOf } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

/** Switches to and focuses `sessionId` if it is already open in a paired/share twin of `targetWorkspaceId`. */
export function focusOpenSessionInTwinRow(
  targetWorkspaceId: string,
  sessionId: string,
  options?: { checkOnly?: boolean; host?: ExecutionHostId }
): boolean {
  const targetScope = parseWorkspaceKey(targetWorkspaceId)
  if (targetScope?.type !== 'folder') {
    return false
  }
  const targetRawId = rawFolderWorkspaceIdOf(targetScope.folderWorkspaceId)
  const state = useAppStore.getState()
  const findSession = (tabs: (typeof state.unifiedTabsByWorktree)[string] | undefined) =>
    tabs?.find(
      (tab) =>
        tab.contentType === 'agent-session' &&
        tab.entityId === sessionId &&
        (!options?.host || structuredAgentSessionOwnerForTab(state, tab) === options.host)
    )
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
    if (options?.checkOnly) {
      return true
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
