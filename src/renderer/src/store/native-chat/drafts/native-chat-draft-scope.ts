import { isPlainRecord } from '#shared/validation/plain-record'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { NativeChatComposerDraftOwner } from './native-chat-composer-draft-storage'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  APPROVAL_WORDS_DRAFT_SCOPE_PREFIX,
  BOT_GROUP_DRAFT_SCOPE_PREFIX,
  BOT_ITEM_COMMENT_DRAFT_SCOPE_PREFIX,
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
  EDIT_DRAFT_SCOPE_PREFIX,
  SETUP_DRAFT_SCOPE_PREFIX,
  PENDING_CREATION_PREFIX,
  QUESTION_ANSWER_DRAFT_SCOPE_PREFIX,
  REPLY_TARGET_DRAFT_SCOPE_PREFIX,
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

/** The unsent answer to a structured chat's open question, kept apart from its composer draft. */
export function questionAnswerDraftScopeKey(sessionId: string): string {
  return `${QUESTION_ANSWER_DRAFT_SCOPE_PREFIX}${sessionId}`
}

/** The unsent words on a structured chat's open approval, kept apart from its question's answer. */
export function approvalWordsDraftScopeKey(sessionId: string): string {
  return `${APPROVAL_WORDS_DRAFT_SCOPE_PREFIX}${sessionId}`
}

/** The conversation whose open question or approval a draft belongs to, or null for other drafts. */
export function promptDraftSessionIdOfDraftScope(scopeKey: string): string | null {
  const prefix = [QUESTION_ANSWER_DRAFT_SCOPE_PREFIX, APPROVAL_WORDS_DRAFT_SCOPE_PREFIX].find(
    (candidate) => scopeKey.startsWith(candidate)
  )
  return prefix ? scopeKey.slice(prefix.length) : null
}

/** Where the reply of a chat's or group's draft is saved. A pane's address can change, so null for it. */
export function replyTargetDraftScopeKey(scopeKey: string): string | null {
  return structuredAgentSessionIdOfDraftScope(scopeKey) !== null ||
    scopeKey.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX)
    ? `${REPLY_TARGET_DRAFT_SCOPE_PREFIX}${scopeKey}`
    : null
}

/** The draft whose reply is saved under this key, or null for any other key. */
export function draftScopeOfReplyTarget(scopeKey: string): string | null {
  return scopeKey.startsWith(REPLY_TARGET_DRAFT_SCOPE_PREFIX)
    ? scopeKey.slice(REPLY_TARGET_DRAFT_SCOPE_PREFIX.length)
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

export function launchTransferId(source: string, to: string): string {
  return `launch-move-${pendingCreationId(source)}:${to}`
}

export type LaunchMoveTarget = {
  readonly destinationScope: string
  readonly owner: NativeChatComposerDraftOwner
  readonly transferId: string
}

export function parseDraftOwner(value: unknown): NativeChatComposerDraftOwner | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const { workspaceId, executionHostId } = value
  const host = typeof executionHostId === 'string' ? parseExecutionHostId(executionHostId) : null
  const panePtyId = value.panePtyId
  return typeof workspaceId === 'string' && host
    ? {
        workspaceId,
        executionHostId: host.id,
        ...(typeof panePtyId === 'string' && panePtyId ? { panePtyId } : {})
      }
    : undefined
}

export function parseLaunchMoveTarget(value: unknown): LaunchMoveTarget | undefined {
  if (!isPlainRecord(value)) {
    return
  }
  const { destinationScope } = value
  const owner = parseDraftOwner(value.owner)
  if (
    typeof destinationScope !== 'string' ||
    !structuredAgentSessionIdOfDraftScope(destinationScope) ||
    !owner ||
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

const BOT_ITEM_QUESTION_DRAFT_SCOPE_PREFIXES = [
  'bot-item-answers:',
  'bot-item-other:',
  'bot-item-skipped:'
]

function botItemQuestionDraftScopePrefix(scopeKey: string): string | null {
  if (!scopeKey.startsWith('bot-item-')) {
    return null
  }
  return BOT_ITEM_QUESTION_DRAFT_SCOPE_PREFIXES.find((p) => scopeKey.startsWith(p)) ?? null
}

/** Maps a legacy bot-scoped item question key (`<prefix><hostId>\0<botId>:<uid>:<askId>`) to its
 *  host-scoped key (`<prefix><hostId>:<uid>:<askId>`), or null otherwise. */
export function canonicalLegacyBotItemQuestionDraftScope(scopeKey: string): string | null {
  const prefix = botItemQuestionDraftScopePrefix(scopeKey)
  if (!prefix) {
    return null
  }
  const rest = scopeKey.slice(prefix.length)
  const nul = rest.indexOf('\u0000')
  if (nul <= 0 || rest.includes('\u0000', nul + 1)) {
    return null
  }
  const afterBot = rest.indexOf(':', nul + 1)
  if (afterBot <= nul + 1) {
    return null
  }
  const askColon = rest.lastIndexOf(':')
  if (askColon <= afterBot + 1 || askColon >= rest.length - 1) {
    return null
  }
  return `${prefix}${rest.slice(0, nul)}${rest.slice(afterBot)}`
}

/** True for a host-scoped item question key, excluding sentinels and empty asks. */
export function isCanonicalBotItemQuestionDraftScope(scopeKey: string): boolean {
  const prefix = botItemQuestionDraftScopePrefix(scopeKey)
  if (!prefix) {
    return false
  }
  const rest = scopeKey.slice(prefix.length)
  if (rest.includes('\u0000')) {
    return false
  }
  const scheme = rest.startsWith('runtime:') || rest.startsWith('ssh:') ? rest.indexOf(':') : -1
  const hostEnd = scheme === -1 ? rest.indexOf(':') : rest.indexOf(':', scheme + 1)
  if (hostEnd <= scheme + 1) {
    return false
  }
  const askColon = rest.lastIndexOf(':')
  return askColon > hostEnd + 1 && askColon < rest.length - 1
}
