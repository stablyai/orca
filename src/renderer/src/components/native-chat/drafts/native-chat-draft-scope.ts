import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  BOT_GROUP_DRAFT_SCOPE_PREFIX,
  BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
  EDIT_DRAFT_SCOPE_PREFIX,
  SETUP_DRAFT_SCOPE_PREFIX,
  isReservedDraftTabId
} from '#shared/native-chat/input/drafts/draft-namespace'

export {
  BOT_GROUP_DRAFT_SCOPE_PREFIX,
  BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX
}

/** A structured chat's draft belongs to its conversation, so it outlives the tab showing it. */
export function structuredAgentSessionDraftScopeKey(sessionId: string): string {
  return `${STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX}${sessionId}`
}

/** The conversation a structured chat's draft belongs to, or null for a pane's draft. */
export function structuredAgentSessionIdOfDraftScope(scopeKey: string): string | null {
  return scopeKey.startsWith(STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX)
    ? scopeKey.slice(STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX.length)
    : null
}

/** Whether a draft scope stages client-local attachments and uploads them in the background. */
export function nativeChatDraftScopeSupportsStagedRemoteUploads(scopeKey: string): boolean {
  return (
    structuredAgentSessionIdOfDraftScope(scopeKey) !== null ||
    scopeKey.startsWith(BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX) ||
    scopeKey.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX)
  )
}

/** A pane key is `<tabId>:<leaf>`; the leaf is a UUID, while a tab id may hold ':' itself. */
export function nativeChatDraftScopeTabId(scopeKey: string): string {
  return scopeKey.slice(0, scopeKey.lastIndexOf(':'))
}

export function isNativeChatEditDraft(scopeKey: string): boolean {
  return scopeKey.startsWith(EDIT_DRAFT_SCOPE_PREFIX)
}

/** Setup survives view close; only queued edits require an open editor lease. */
export function isNativeChatSetupDraft(scopeKey: string): boolean {
  return scopeKey.startsWith(SETUP_DRAFT_SCOPE_PREFIX)
}

export function isNativeChatMemoryOnlyDraft(scopeKey: string): boolean {
  return isNativeChatEditDraft(scopeKey) || isNativeChatSetupDraft(scopeKey)
}

export function parseDraftPane(scope: string) {
  const pane = parsePaneKey(scope)
  return pane && !isReservedDraftTabId(pane.tabId) ? pane : null
}
