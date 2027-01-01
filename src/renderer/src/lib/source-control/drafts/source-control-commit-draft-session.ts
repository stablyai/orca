import {
  COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX,
  REVIEW_TEXT_DRAFT_SCOPE_PREFIX
} from '#shared/native-chat/input/drafts/draft-namespace'
import { isRemovedRuntimeHostId } from '@/store/host-catalog/removed-runtime-host-rows'
import { listNativeChatComposerDraftScopes } from '@/store/native-chat/drafts/native-chat-composer-draft-listing'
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
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

// A commit message is kept in chat's draft store, so a restart keeps it like a chat draft.
function commitDraftScope(draftKey: string): string {
  return `${COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX}${draftKey}`
}

/** Key of the commit under way; ends like a host's key, so removing the worktree finds it too. */
export function sentCommitKey(draftKey: string): string {
  return `sent::${draftKey}`
}

export function readCommitDraft(draftKey: string): string {
  return readNativeChatDraftCache(commitDraftScope(draftKey))
}

export function saveCommitDraft(draftKey: string, message: string): void {
  writeNativeChatDraftCache(commitDraftScope(draftKey), message)
}

// The Create PR form's text, saved beside the commit message.
function reviewTextScope(draftKey: string): string {
  return `${REVIEW_TEXT_DRAFT_SCOPE_PREFIX}${draftKey}`
}

export function readSavedReviewText(draftKey: string): string {
  return readNativeChatDraftCache(reviewTextScope(draftKey))
}

export function saveReviewText(draftKey: string, text: string): void {
  writeNativeChatDraftCache(reviewTextScope(draftKey), text)
}

/** Forgets the commit message, the commit under way and the Create PR text. */
export function clearCommitDraft(draftKey: string): void {
  deleteNativeChatComposerDraft(commitDraftScope(sentCommitKey(draftKey)))
  deleteNativeChatComposerDraft(commitDraftScope(draftKey))
  deleteNativeChatComposerDraft(reviewTextScope(draftKey))
}

/** Commit messages lost with this host; a removed server takes the WSL hosts reached through it too. */
export function countCommitMessagesOfRemovedHost(
  hostId: ExecutionHostId,
  /** Removal clears listed workspaces only. */
  listedWorkspaceIds: ReadonlySet<string>
): number {
  const host = parseExecutionHostId(hostId)
  const removedServers = new Set(host?.kind === 'runtime' ? [host.environmentId] : [])
  return listNativeChatComposerDraftScopes(COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX).filter((scope) => {
    // The commit under way starts with `sent::`, so it never counts as a host's message.
    const draftKey = scope.slice(COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX.length)
    const draftHostId = draftKey.split('::', 1)[0]
    return (
      (draftHostId === hostId || isRemovedRuntimeHostId(draftHostId, removedServers)) &&
      listedWorkspaceIds.has(draftKey.slice(draftHostId.length + 2)) &&
      readNativeChatDraftCache(scope).trim() !== ''
    )
  }).length
}

/** Tells of saved text that loads late and of changes made in another window. */
export function subscribeCommitDraft(draftKey: string, listener: () => void): () => void {
  const stops = [
    commitDraftScope(draftKey),
    commitDraftScope(sentCommitKey(draftKey)),
    reviewTextScope(draftKey)
  ].map((scope) => subscribeToNativeChatComposerDraft(scope, listener))
  return () => stops.forEach((stop) => stop())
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
        scope === reviewTextScope(worktreeId) ||
        ([COMMIT_MESSAGE_DRAFT_SCOPE_PREFIX, REVIEW_TEXT_DRAFT_SCOPE_PREFIX].some((prefix) =>
          scope.startsWith(prefix)
        ) &&
          scope.endsWith(`::${worktreeId}`))
    )
  } else {
    clearCommitDraft(hostId === LOCAL_EXECUTION_HOST_ID ? worktreeId : `${hostId}::${worktreeId}`)
  }
}
