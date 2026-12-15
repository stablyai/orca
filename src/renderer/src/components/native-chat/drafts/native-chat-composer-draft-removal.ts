import { evictedPersistedScopes } from './native-chat-composer-draft-eviction'
import {
  installNativeChatDraftRecord,
  notifyScope,
  records,
  reconcileRestoredImageChecks,
  retireNativeChatComposerSubmissionsWhere,
  scopeListeners
} from './native-chat-composer-draft-memory'
import {
  deleteLoadingNativeChatComposerDraftsWhere,
  persistNativeChatComposerDraft
} from './native-chat-composer-draft-persistence'
import { releaseNativeChatStagedFiles } from './native-chat-draft-attachment-staging'
import { clearNativeChatReplyTargetsWhere } from '../composer/reply/native-chat-reply-target'
import type {
  StoredNativeChatComposerDraft,
  NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'

export function deleteNativeChatComposerDraftsWhere(
  matches: (scope: string, draft: StoredNativeChatComposerDraft | undefined) => boolean
): void {
  deleteLoadingNativeChatComposerDraftsWhere(matches)
  retireNativeChatComposerSubmissionsWhere(matches)
  // A reply belongs to its workspace through its own owner too, whether or not its draft names one.
  clearNativeChatReplyTargetsWhere((scope, owner) => {
    const record = records.get(scope)
    return matches(
      scope,
      owner && !record?.owner ? { text: '', images: [], savedAt: 0, ...record, owner } : record
    )
  })
  for (const scope of new Set([
    ...records.keys(),
    ...evictedPersistedScopes.keys(),
    ...scopeListeners.keys()
  ])) {
    const draft = records.get(scope)
    const evicted = !draft && evictedPersistedScopes.has(scope)
    const owner = evicted ? evictedPersistedScopes.get(scope) : undefined
    const candidate =
      draft ??
      (evicted ? { text: '', images: [], savedAt: 0, ...(owner ? { owner } : {}) } : undefined)
    if (matches(scope, candidate)) {
      releaseNativeChatStagedFiles(scope)
      installNativeChatDraftRecord(scope)
      reconcileRestoredImageChecks(scope, [])
      notifyScope(scope)
      if (draft || evicted) {
        persistNativeChatComposerDraft(scope, 'immediate')
      }
    }
  }
}

import { currentDraftScope } from './native-chat-launch-draft-source'
import {
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
  nativeChatDraftScopeTabId
} from './native-chat-draft-scope'

export function deleteNativeChatComposerDraft(scopeKey: string): void {
  scopeKey = currentDraftScope(scopeKey)
  deleteNativeChatComposerDraftsWhere((key) => key === scopeKey)
}

/** Delete closed-tab pane drafts; conversation-scoped drafts outlive their tabs. */
export function deleteNativeChatComposerDraftsForTab(tabId: string): void {
  deleteNativeChatComposerDraftsWhere(
    (scopeKey) =>
      !scopeKey.startsWith(STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX) &&
      nativeChatDraftScopeTabId(scopeKey) === tabId
  )
}

/** Drops every draft written in a workspace the user removed, open and closed chats alike. */
export function deleteNativeChatComposerDraftsOwnedBy(owner: NativeChatComposerDraftOwner): void {
  deleteNativeChatComposerDraftsWhere(
    (_scopeKey, draft) =>
      draft?.owner?.workspaceId === owner.workspaceId &&
      draft.owner.executionHostId === owner.executionHostId
  )
}
