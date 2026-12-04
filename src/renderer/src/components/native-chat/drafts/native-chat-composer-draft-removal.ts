import {
  installNativeChatDraftRecord,
  notifyScope,
  records,
  reconcileRestoredImageChecks,
  releaseNativeChatComposerSubmission,
  retireNativeChatComposerSubmissionsWhere,
  scopeListeners,
  submissions
} from './native-chat-composer-draft-memory'
import { persistNativeChatComposerDraft } from './native-chat-composer-draft-persistence'
import { deleteLoadingNativeChatComposerDraftsWhere } from './native-chat-composer-draft-load'
import { releaseNativeChatStagedFiles } from './native-chat-draft-attachment-staging'
import type {
  StoredNativeChatComposerDraft,
  NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'

export function deleteNativeChatComposerDraftsWhere(
  matches: (scope: string, draft: StoredNativeChatComposerDraft | undefined) => boolean
): void {
  deleteLoadingNativeChatComposerDraftsWhere(matches)
  retireNativeChatComposerSubmissionsWhere(matches)
  for (const scope of new Set([...records.keys(), ...scopeListeners.keys()])) {
    if (matches(scope, records.get(scope))) {
      removeDraftScope(scope)
    }
  }
}

function removeDraftScope(scope: string): void {
  const draft = records.get(scope)
  releaseNativeChatStagedFiles(scope)
  installNativeChatDraftRecord(scope)
  reconcileRestoredImageChecks(scope, [])
  notifyScope(scope)
  if (draft) {
    persistNativeChatComposerDraft(scope, 'immediate')
  }
}

import { currentDraftScope } from './native-chat-launch-draft-source'
import {
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
  nativeChatDraftScopeTabId
} from './native-chat-draft-scope'

/** Touches only this scope, so deleting one chat never walks every loaded draft. */
export function deleteNativeChatComposerDraft(scopeKey: string): void {
  const scope = currentDraftScope(scopeKey)
  deleteLoadingNativeChatComposerDraftsWhere((key) => key === scope)
  for (const submission of submissions.get(scope) ?? []) {
    releaseNativeChatComposerSubmission(scope, submission)
  }
  if (records.has(scope) || scopeListeners.has(scope)) {
    removeDraftScope(scope)
  }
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
