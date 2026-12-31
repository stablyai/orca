import { cancelPendingConversationReferences } from './native-chat-pending-conversation-references'
import {
  hasLocalChange,
  installNativeChatDraftRecord,
  load,
  notifyScope,
  records,
  reconcileRestoredImageChecks,
  retireNativeChatComposerSubmissionsWhere,
  scopeListeners
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { discardLaunchAdditions } from '@/store/native-chat/drafts/native-chat-launch-draft-recovery'
import { retirePendingCreationDraft } from '@/store/native-chat/drafts/native-chat-launch-draft-checkpoint'
import { pendingPaneDraftMoves } from '@/store/native-chat/drafts/native-chat-pane-draft-moves'
import {
  deleteLoadingNativeChatComposerDraftsWhere,
  persistNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { releaseNativeChatStagedFiles } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { clearNativeChatReplyTargetsWhere } from '@/store/native-chat/replies/native-chat-reply-target'
import type {
  StoredNativeChatComposerDraft,
  NativeChatComposerDraftOwner
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'

export function deleteNativeChatComposerDraftsWhere(
  requested: (scope: string, draft: StoredNativeChatComposerDraft | undefined) => boolean
): void {
  // A saved reply goes with the draft it belongs to.
  const matches: typeof requested = (scope, draft) =>
    requested(draftScopeOfReplyTarget(scope) ?? scope, draft)
  deleteLoadingNativeChatComposerDraftsWhere(matches)
  cancelPendingConversationReferences((scope) => matches(scope, records.get(scope)))
  retireNativeChatComposerSubmissionsWhere(matches)
  // A reply belongs to its workspace through its own owner too, whether or not its draft names one.
  clearNativeChatReplyTargetsWhere((scope, owner) => {
    const record = records.get(scope)
    return matches(
      scope,
      owner && !record?.owner ? { text: '', images: [], savedAt: 0, ...record, owner } : record
    )
  })
  for (const scope of new Set([...records.keys(), ...scopeListeners.keys()])) {
    const draft = records.get(scope)
    if (matches(scope, draft)) {
      releaseNativeChatStagedFiles(scope)
      installNativeChatDraftRecord(scope)
      reconcileRestoredImageChecks(scope, [])
      notifyScope(scope)
      if (draft) {
        retirePendingCreationDraft(scope, true)
        persistNativeChatComposerDraft(scope, 'immediate')
      }
    }
  }
}

import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  draftScopeOfReplyTarget,
  isNativeChatEditDraft,
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
  pendingCreationId,
  promptDraftSessionIdOfDraftScope,
  nativeChatDraftScopeTabId
} from '@/store/native-chat/drafts/native-chat-draft-scope'

export function isUnsentChatMessageDraft(
  scope: string,
  draft: StoredNativeChatComposerDraft | undefined
): boolean {
  return (
    draft !== undefined &&
    !isNativeChatEditDraft(scope) &&
    promptDraftSessionIdOfDraftScope(scope) === null &&
    draftScopeOfReplyTarget(scope) === null &&
    (draft.text.trim().length > 0 || draft.images.length > 0)
  )
}

export function deleteNativeChatComposerDraft(
  scopeKey: string,
  options?: { preserveUnsentChatDrafts?: boolean }
): void {
  const preserve = options?.preserveUnsentChatDrafts === true
  scopeKey = currentDraftScope(scopeKey)
  if (preserve && isUnsentChatMessageDraft(scopeKey, records.get(scopeKey))) {
    return
  }
  if (!records.has(scopeKey)) {
    retirePendingCreationDraft(scopeKey, hasLocalChange(scopeKey))
  }
  deleteNativeChatComposerDraftsWhere(
    (key, draft) =>
      key === scopeKey && !(preserve && isUnsentChatMessageDraft(key, records.get(key) ?? draft))
  )
}

/** Delete closed-tab pane drafts; conversation-scoped drafts outlive their tabs. */
export function deleteNativeChatComposerDraftsForTab(
  tabId: string,
  options?: { preserveUnsentChatDrafts?: boolean }
): void {
  const preserve = options?.preserveUnsentChatDrafts === true
  // A user-close abandons even an unread draft still stored at the previous pane address.
  if (!preserve && (!load.hydrated || load.gaveUp)) {
    for (const [from, to] of pendingPaneDraftMoves()) {
      if (nativeChatDraftScopeTabId(to) === tabId && !records.has(from)) {
        persistNativeChatComposerDraft(from, 'immediate')
      }
    }
  }
  deleteNativeChatComposerDraftsWhere(
    (scopeKey, draft) =>
      !(preserve && isUnsentChatMessageDraft(scopeKey, records.get(scopeKey) ?? draft)) &&
      !scopeKey.startsWith(STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX) &&
      !pendingCreationId(scopeKey) &&
      nativeChatDraftScopeTabId(scopeKey) === tabId
  )
}

/** Drops every draft written in a workspace the user removed, open and closed chats alike. */
export function deleteNativeChatComposerDraftsOwnedBy(
  owner: NativeChatComposerDraftOwner,
  options?: { preserveUnsentChatDrafts?: boolean }
): void {
  const preserve = options?.preserveUnsentChatDrafts === true
  const removed = preserve ? new Map<string, number>() : discardLaunchAdditions(owner)
  deleteNativeChatComposerDraftsWhere((scope, draft) => {
    if (preserve && isUnsentChatMessageDraft(scope, records.get(scope) ?? draft)) {
      return false
    }
    const target = pendingCreationId(scope) ? draft?.launchMoveTarget : undefined
    if (draft && !draft.owner && !target && draft.savedAt <= (removed.get(scope) ?? -Infinity)) {
      return true
    }
    return [draft?.owner, target?.owner].some(
      (route) =>
        route?.workspaceId === owner.workspaceId && route.executionHostId === owner.executionHostId
    )
  })
}
