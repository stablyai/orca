import { useAppStore } from '@/store'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isTabOwnedByThisWindow,
  ownerWindowKeyOfAgentSession,
  ownerWindowKeyOfTab
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  isChatTabDrawnByThisWindow,
  isWorkspaceDrawnByThisWindow
} from '@/lib/workspace/ownership/chat-tab-window'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { StructuredSessionOpenResult } from '#shared/agent-session/view/open-structured-agent-session'
import type { WindowOwnershipSnapshot } from '#shared/window-ownership/window-claims'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { rawFolderWorkspaceIdOf } from '#shared/workspace/identity/shared-folder-workspace-id'

type QuestionState = WorktreeRuntimeOwnerState & Pick<AppState, 'unifiedTabsByWorktree'>

function hasOwnedTwin(
  state: QuestionState,
  workspaceId: string,
  hostId: ExecutionHostId,
  sessionId: string,
  snapshot?: WindowOwnershipSnapshot
): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type !== 'folder') {
    return false
  }
  return ownWorkspaceEntries(state.unifiedTabsByWorktree).some(([key, tabs]) => {
    const other = parseWorkspaceKey(key)
    if (
      key === workspaceId ||
      other?.type !== 'folder' ||
      rawFolderWorkspaceIdOf(other.folderWorkspaceId) !==
        rawFolderWorkspaceIdOf(scope.folderWorkspaceId) ||
      !isWorkspaceDrawnByThisWindow(key, hostId, snapshot)
    ) {
      return false
    }
    return tabs.some(
      (tab) =>
        tab.worktreeId === key &&
        tab.contentType === 'agent-session' &&
        tab.entityId === sessionId &&
        !!(tab.executionHostId || getKnownExecutionHostIdForWorktree(state, key)) &&
        structuredAgentSessionOwnerForTab(state, tab) === hostId &&
        isTabOwnedByThisWindow(key, tab.id, hostId, snapshot)
    )
  })
}

/** An older window list names only tabs, so a reopened chat's tab can't be told from another's. */
function isChatTabOwnerUnknown(
  snapshot: WindowOwnershipSnapshot,
  workspaceId: string,
  hostId: ExecutionHostId,
  sessionId: string
): boolean {
  const split = snapshot.splitByWorkspace?.[workspaceIdentityOf(hostId, workspaceId)] ?? []
  const knownIds = [
    structuredAgentSessionTabId(sessionId),
    structuredAgentSessionHostTabId(sessionId)
  ]
  return split.some(
    (entry) =>
      entry.agentSessionIds === undefined && entry.tabIds.some((id) => !knownIds.includes(id))
  )
}

/** Another window surely draws the chat, and main can send the jump there. */
export function questionOwnedElsewhere(
  workspaceId: string,
  hostId: ExecutionHostId,
  sessionId: string,
  snapshot: WindowOwnershipSnapshot = getWindowOwnershipSnapshot()
): boolean {
  return (
    hasWindowOwnershipSnapshotHydrated() &&
    typeof window.api?.ownership?.openBot === 'function' &&
    !isChatTabOwnerUnknown(snapshot, workspaceId, hostId, sessionId) &&
    ownerWindowKeyOfTab(workspaceId, structuredAgentSessionTabId(sessionId), hostId, snapshot) !==
      currentWindowKey()
  )
}

export function questionHomeOwned(
  state: QuestionState,
  workspaceId: string,
  hostId: ExecutionHostId,
  sessionId: string,
  snapshot?: WindowOwnershipSnapshot
): boolean {
  if (!isWorkspaceDrawnByThisWindow(workspaceId, hostId, snapshot)) {
    return false
  }
  const candidates = (state.unifiedTabsByWorktree[workspaceId] ?? []).filter(
    (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
  )
  let sameHost = false
  let unknown = false
  for (const tab of candidates) {
    if (!(tab.executionHostId || getKnownExecutionHostIdForWorktree(state, tab.worktreeId))) {
      unknown = true
      continue
    }
    if (structuredAgentSessionOwnerForTab(state, tab) !== hostId) {
      continue
    }
    sameHost = true
    if (isTabOwnedByThisWindow(workspaceId, tab.id, hostId, snapshot)) {
      return true
    }
  }
  if (sameHost || unknown) {
    return hasOwnedTwin(state, workspaceId, hostId, sessionId, snapshot)
  }
  const ownership = snapshot ?? getWindowOwnershipSnapshot()
  if (isChatTabOwnerUnknown(ownership, workspaceId, hostId, sessionId)) {
    return hasOwnedTwin(state, workspaceId, hostId, sessionId, ownership)
  }
  return (
    ownerWindowKeyOfAgentSession(workspaceId, sessionId, hostId, ownership) ===
      currentWindowKey() || hasOwnedTwin(state, workspaceId, hostId, sessionId, ownership)
  )
}

export function questionOpenedDestination(
  result: Extract<StructuredSessionOpenResult, { kind: 'opened' }>,
  hostId: ExecutionHostId,
  sessionId: string
) {
  const state = useAppStore.getState()
  const workspaceId = result.target.worktreeId
  const tab = selectFocusedChatTab(state, workspaceId)
  if (
    state.activeWorktreeId !== workspaceId ||
    !tab ||
    tab.id !== result.tab.id ||
    tab.worktreeId !== workspaceId ||
    tab.entityId !== sessionId ||
    result.target.sessionId !== sessionId ||
    result.tab.sessionId !== sessionId ||
    !(tab.executionHostId || getKnownExecutionHostIdForWorktree(state, tab.worktreeId)) ||
    structuredAgentSessionOwnerForTab(state, tab) !== hostId ||
    !isChatTabDrawnByThisWindow(workspaceId, tab.id, hostId)
  ) {
    return null
  }
  return { workspaceId, hostId, tabId: tab.id }
}
