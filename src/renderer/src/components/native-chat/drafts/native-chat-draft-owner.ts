import {
  nativeChatDraftScopeTabId,
  parseDraftPane,
  pendingCreationId,
  structuredAgentSessionIdOfDraftScope
} from '@/components/native-chat/drafts/native-chat-draft-scope'
import {
  chatWorkspaceByTabId,
  structuredChatTabBySessionId,
  structuredChatWorkspacesBySessionId
} from '../../../lib/agent-session/tab-identity/structured-chat-tab-index'
import { resolveWorktreeOperationRoute } from '../../../lib/workspace/ownership/worktree-operation-route'
import type { AppState } from '../../../store/types'
import { pendingChatAccountOwner } from '@/lib/workspace/ownership/visible-account-surface'
import type { NativeChatComposerDraftOwner } from '@/components/native-chat/drafts/native-chat-composer-draft-storage'

function workspaceOfDraftScope(
  state: Pick<AppState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>,
  scopeKey: string
): string | null {
  const sessionId = structuredAgentSessionIdOfDraftScope(scopeKey)
  return sessionId !== null
    ? (structuredChatWorkspacesBySessionId(state.unifiedTabsByWorktree, sessionId)[0] ?? null)
    : chatWorkspaceByTabId(state.tabsByWorktree, nativeChatDraftScopeTabId(scopeKey))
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
  const id = structuredAgentSessionIdOfDraftScope(scopeKey)
  const tab = id
    ? structuredChatTabBySessionId(state.unifiedTabsByWorktree, workspaceId, id)
    : undefined
  const executionHostId =
    tab?.executionHostId ?? resolveWorktreeOperationRoute(state, workspaceId)?.executionHostId
  if (!executionHostId) {
    return undefined
  }
  const pane = parseDraftPane(scopeKey)
  const panePtyId = pane && state.terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
  return { workspaceId, executionHostId, ...(panePtyId ? { panePtyId } : {}) }
}
