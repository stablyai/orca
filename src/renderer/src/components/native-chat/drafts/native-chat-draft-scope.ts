import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'

const PENDING_CREATION_PREFIX = 'pending-worktree-creation:'
export const STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX = 'agent-session:'
export const BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX = 'bot-item-comment:'
export const BOT_GROUP_DRAFT_SCOPE_PREFIX = 'bot-group:'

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
  return scopeKey.startsWith('queued-edit:')
}

/** Setup survives view close; only queued edits require an open editor lease. */
export function isNativeChatSetupDraft(scopeKey: string): boolean {
  return scopeKey.startsWith('agent-setup:')
}

export function isNativeChatMemoryOnlyDraft(scopeKey: string): boolean {
  return isNativeChatEditDraft(scopeKey) || isNativeChatSetupDraft(scopeKey)
}

/** Draft scope of the chat composer shown while this creation has no workspace yet. */
export function pendingCreationChatDraftScopeKey(creationId: string): string {
  return `${PENDING_CREATION_PREFIX}${creationId}`
}

/** A creation or conversation can end with exactly the same UUID as a terminal leaf. */
export function parseDraftPane(scope: string) {
  return scope.startsWith(PENDING_CREATION_PREFIX) ||
    isNativeChatMemoryOnlyDraft(scope) ||
    nativeChatDraftScopeSupportsStagedRemoteUploads(scope)
    ? null
    : parsePaneKey(scope)
}
