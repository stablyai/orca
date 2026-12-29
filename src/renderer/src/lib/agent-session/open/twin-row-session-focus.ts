// When a session is already open in a paired/share twin of the target folder workspace,
// switch to that row and focus its existing tab rather than opening a duplicate tab id.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { useAppStore } from '@/store'
import { rawFolderWorkspaceIdOf } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isChatTabDrawnByThisWindow } from '@/lib/workspace/ownership/chat-tab-window'

type TwinRowFocusOptions = {
  /** Only answer whether a twin has it open. */
  checkOnly?: boolean
  host?: ExecutionHostId
  /** Accept only a tab this window draws on the question's host, and report the one focused. */
  question?: {
    hostId: ExecutionHostId
    onFocused: (workspaceId: string, hostId: ExecutionHostId, tabId: string) => void
  }
}

/** Switches to and focuses `sessionId` if it is already open in a paired/share twin of `targetWorkspaceId`. */
export function focusOpenSessionInTwinRow(
  targetWorkspaceId: string,
  sessionId: string,
  { checkOnly, host, question }: TwinRowFocusOptions = {}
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
        (!host || structuredAgentSessionOwnerForTab(state, tab) === host) &&
        (!question ||
          ((tab.executionHostId || getKnownExecutionHostIdForWorktree(state, tab.worktreeId)) &&
            structuredAgentSessionOwnerForTab(state, tab) === question.hostId &&
            isChatTabDrawnByThisWindow(tab.worktreeId, tab.id, question.hostId)))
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
    if (checkOnly) {
      return true
    }
    state.setActiveView('terminal')
    state.setActiveWorktree(worktreeId, question?.hostId ?? existing.executionHostId ?? undefined)
    state.focusGroup(worktreeId, existing.groupId)
    state.activateTab(existing.id, { worktreeId })
    state.setActiveTabType('agent-session', worktreeId)
    requestNativeChatComposerFocus(existing.id, { revealDraft: true })
    question?.onFocused(worktreeId, question.hostId, existing.id)
    return true
  }
  return false
}
