import {
  nativeChatDraftScopeTabId,
  parseDraftPane,
  pendingCreationId,
  questionAnswerSessionIdOfDraftScope,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  chatWorkspaceByTabId,
  structuredChatTabBySessionId,
  structuredChatWorkspacesBySessionId
} from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { pendingChatAccountOwner } from '@/lib/workspace/ownership/visible-account-surface'
import type { NativeChatComposerDraftOwner } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'

const chatSessionIdOfDraftScope = (scopeKey: string): string | null =>
  structuredAgentSessionIdOfDraftScope(scopeKey) ?? questionAnswerSessionIdOfDraftScope(scopeKey)

function workspaceOfDraftScope(
  state: Pick<AppState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>,
  scopeKey: string
): string | null {
  const sessionId = chatSessionIdOfDraftScope(scopeKey)
  return sessionId !== null
    ? (structuredChatWorkspacesBySessionId(state.unifiedTabsByWorktree, sessionId)[0] ?? null)
    : chatWorkspaceByTabId(state.tabsByWorktree, nativeChatDraftScopeTabId(scopeKey))
}

export function draftHost(state: AppState, workspaceId: string, tabHost?: ExecutionHostId) {
  const route = resolveWorktreeOperationRoute(state, workspaceId)
  // A mirrored SSH tab names the paired server. Removal uses the underlying SSH host.
  if (
    route?.executionHostId?.startsWith('ssh:') &&
    route.runtimeEnvironmentId &&
    tabHost === toRuntimeExecutionHostId(route.runtimeEnvironmentId)
  ) {
    return route.executionHostId
  }
  return tabHost ?? route?.executionHostId
}

/** Resolve the same workspace/host route for draft creation and removal so teardown finds the draft. */
export function resolveNativeChatDraftOwner(
  state: AppState,
  scopeKey: string
): NativeChatComposerDraftOwner | undefined {
  const creationId = pendingCreationId(scopeKey)
  if (creationId) {
    const { hostId, sourceWorktreeId } = pendingChatAccountOwner(state, creationId)
    const workspaceId = state.pendingWorktreeCreations[creationId]?.worktreeId ?? sourceWorktreeId
    return workspaceId && hostId ? { workspaceId, executionHostId: hostId } : undefined
  }
  const workspaceId = workspaceOfDraftScope(state, scopeKey)
  if (!workspaceId) {
    return undefined
  }
  const id = chatSessionIdOfDraftScope(scopeKey)
  const tab = id
    ? structuredChatTabBySessionId(state.unifiedTabsByWorktree, workspaceId, id)
    : undefined
  const executionHostId = draftHost(state, workspaceId, tab?.executionHostId)
  if (!executionHostId) {
    return undefined
  }
  const pane = parseDraftPane(scopeKey)
  const panePtyId = pane && state.terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
  return { workspaceId, executionHostId, ...(panePtyId ? { panePtyId } : {}) }
}
