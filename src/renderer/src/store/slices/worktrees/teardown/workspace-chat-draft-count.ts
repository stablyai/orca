import {
  isNativeChatEditDraft,
  records
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  draftScopeOfReplyTarget,
  nativeChatDraftScopeTabId,
  pendingCreationId,
  promptDraftSessionIdOfDraftScope,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import type { WorkspaceChatDraftKeys } from './removed-worktree-chat-drafts'

/** Unsent messages `deleteWorkspaceChatDrafts(keys)` would delete; a picked target alone is none. */
export function countWorkspaceChatDrafts(keys: WorkspaceChatDraftKeys): number {
  const conversations = new Set(keys.conversations.map(currentDraftScope))
  const terminalTabIds = new Set(keys.terminalTabIds)
  const workspaceIdsByHost = new Map<string, Set<string>>()
  for (const { executionHostId, workspaceId } of keys.owners) {
    const workspaceIds = workspaceIdsByHost.get(executionHostId)
    if (workspaceIds) {
      workspaceIds.add(workspaceId)
    } else {
      workspaceIdsByHost.set(executionHostId, new Set([workspaceId]))
    }
  }
  let count = 0
  for (const [scope, draft] of records) {
    if (
      isNativeChatEditDraft(scope) ||
      promptDraftSessionIdOfDraftScope(scope) !== null ||
      draftScopeOfReplyTarget(scope) !== null ||
      (!draft.text.trim() && draft.images.length === 0)
    ) {
      continue
    }
    const isPending = pendingCreationId(scope) !== undefined
    const owners = [draft.owner, isPending ? draft.launchMoveTarget?.owner : undefined]
    const isOwned = owners.some(
      (route) => route && workspaceIdsByHost.get(route.executionHostId)?.has(route.workspaceId)
    )
    // A same-id workspace on another host keeps its own drafts.
    const isElsewhere =
      draft.owner !== undefined && !workspaceIdsByHost.has(draft.owner.executionHostId)
    const isInTab =
      !isElsewhere &&
      (conversations.has(scope) ||
        (!isPending &&
          structuredAgentSessionIdOfDraftScope(scope) === null &&
          terminalTabIds.has(nativeChatDraftScopeTabId(scope))))
    count += isOwned || isInTab ? 1 : 0
  }
  return count
}
