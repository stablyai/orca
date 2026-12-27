import { COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { subscribeToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import {
  deleteNativeChatComposerDraft,
  deleteNativeChatComposerDraftsWhere
} from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

// A commit message is kept in chat's draft store, so a restart keeps it like a chat draft.
function commitDraftScope(draftKey: string): string {
  return `${COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX}${draftKey}`
}

export function readCommitDraft(draftKey: string): string {
  return readNativeChatDraftCache(commitDraftScope(draftKey))
}

export function saveCommitDraft(draftKey: string, message: string): void {
  writeNativeChatDraftCache(commitDraftScope(draftKey), message)
}

export function clearCommitDraft(draftKey: string): void {
  deleteNativeChatComposerDraft(commitDraftScope(draftKey))
}

/** Tells of saved text that loads late and of changes made in another window. */
export function subscribeCommitDraft(draftKey: string, listener: () => void): () => void {
  return subscribeToNativeChatComposerDraft(commitDraftScope(draftKey), listener)
}

const retirementListeners = new Set<(worktreeId: string, hostId?: ExecutionHostId) => void>()

export function subscribeWorktreeCommitDraftRetirement(
  listener: (worktreeId: string, hostId?: ExecutionHostId) => void
): void {
  retirementListeners.add(listener)
}

/** Successful removal and authoritative purge, including owners with no mounted panel. */
export function retireRemovedWorktreeCommitDrafts(
  worktreeId: string,
  hostId?: ExecutionHostId
): void {
  for (const listener of retirementListeners) {
    listener(worktreeId, hostId)
  }
  if (hostId === undefined) {
    deleteNativeChatComposerDraftsWhere(
      (scope) =>
        scope === commitDraftScope(worktreeId) ||
        (scope.startsWith(COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX) && scope.endsWith(`::${worktreeId}`))
    )
  } else {
    clearCommitDraft(hostId === LOCAL_EXECUTION_HOST_ID ? worktreeId : `${hostId}::${worktreeId}`)
  }
}
