import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { NativeChatComposerDraftOwner } from './native-chat-composer-draft-storage'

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

export function pendingCreationId(scope: string): string | undefined {
  return scope.startsWith(PENDING_CREATION_PREFIX)
    ? scope.slice(PENDING_CREATION_PREFIX.length) || undefined
    : undefined
}

/** A creation or conversation can end with exactly the same UUID as a terminal leaf. */
export function parseDraftPane(scope: string) {
  return scope.startsWith(PENDING_CREATION_PREFIX) ||
    nativeChatDraftScopeSupportsStagedRemoteUploads(scope)
    ? null
    : parsePaneKey(scope)
}

export function launchTransferId(source: string, to: string): string {
  return `launch-move-${pendingCreationId(source)}:${to}`
}

export type LaunchMoveTarget = {
  readonly destinationScope: string
  readonly owner: NativeChatComposerDraftOwner
  readonly transferId: string
}

export function parseDraftOwner(value: unknown): NativeChatComposerDraftOwner | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('workspaceId' in value) ||
    !('executionHostId' in value)
  ) {
    return undefined
  }
  const { workspaceId, executionHostId } = value
  const host = typeof executionHostId === 'string' ? parseExecutionHostId(executionHostId) : null
  const panePtyId = 'panePtyId' in value ? value.panePtyId : undefined
  return typeof workspaceId === 'string' && host
    ? {
        workspaceId,
        executionHostId: host.id,
        ...(typeof panePtyId === 'string' && panePtyId ? { panePtyId } : {})
      }
    : undefined
}

export function parseLaunchMoveTarget(value: unknown): LaunchMoveTarget | undefined {
  if (!value || typeof value !== 'object' || !('destinationScope' in value)) {
    return
  }
  const { destinationScope } = value
  const owner = 'owner' in value ? parseDraftOwner(value.owner) : undefined
  if (
    typeof destinationScope !== 'string' ||
    !structuredAgentSessionIdOfDraftScope(destinationScope) ||
    !owner ||
    !('transferId' in value) ||
    typeof value.transferId !== 'string'
  ) {
    return
  }
  return { destinationScope, owner, transferId: value.transferId }
}

/** A pane key is `<tabId>:<leaf>`; the leaf is a UUID, while a tab id may hold ':' itself. */
export function nativeChatDraftScopeTabId(scopeKey: string): string {
  return scopeKey.slice(0, scopeKey.lastIndexOf(':'))
}
