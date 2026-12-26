import {
  isNativeChatEditDraft,
  records
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  nativeChatDraftScopeTabId,
  pendingCreationId,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import type { WorkspaceChatDraftKeys } from './removed-worktree-chat-drafts'

/** Unsent messages `deleteWorkspaceChatDrafts(keys)` would delete; a picked target alone is none. */
export function countWorkspaceChatDrafts(keys: WorkspaceChatDraftKeys): number {
  const conversations = new Set(keys.conversations.map(currentDraftScope))
  const terminalTabIds = new Set(keys.terminalTabIds)
  const hostIds = new Set(keys.owners.map((owner) => owner.executionHostId))
  let count = 0
  for (const [scope, draft] of records) {
    if (isNativeChatEditDraft(scope) || (!draft.text.trim() && draft.images.length === 0)) {
      continue
    }
    const isPending = pendingCreationId(scope) !== undefined
    const owners = [draft.owner, isPending ? draft.launchMoveTarget?.owner : undefined]
    const isOwned = owners.some((route) =>
      keys.owners.some(
        (owner) =>
          route?.workspaceId === owner.workspaceId &&
          route.executionHostId === owner.executionHostId
      )
    )
    // A same-id workspace on another host keeps its own drafts.
    const isElsewhere = draft.owner !== undefined && !hostIds.has(draft.owner.executionHostId)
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
