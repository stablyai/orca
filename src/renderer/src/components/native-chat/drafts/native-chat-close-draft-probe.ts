import type { ChatDraftVerdict } from '../../../../../shared/agent-conversations/agent-chat-draft-probe'
import { load, records, refusedScopes, hasLocalChange } from './native-chat-composer-draft-memory'
import {
  nativeChatDraftScopeTabId,
  structuredAgentSessionDraftScopeKey,
  structuredAgentSessionIdOfDraftScope
} from './native-chat-draft-scope'

/**
 * Whether closing a chat's tab could lose input. Only a store whose saved drafts were read (not one whose load gave up) with every change saved can say
 * 'clean'; anything not yet known (still loading, a refused save, an unsaved edit) is 'unavailable'.
 */
export function probeNativeChatCloseDraft(
  sessionId: string,
  tabIds: readonly string[]
): ChatDraftVerdict {
  const own = structuredAgentSessionDraftScopeKey(sessionId)
  const tabs = new Set(tabIds)
  const scopes = [own, ...[...records.keys()].filter((scope) => scope !== own)].filter((scope) => {
    const session = structuredAgentSessionIdOfDraftScope(scope)
    return session !== null ? session === sessionId : tabs.has(nativeChatDraftScopeTabId(scope))
  })
  if (!load.read || scopes.some((scope) => refusedScopes.has(scope) || hasLocalChange(scope))) {
    return 'unavailable'
  }
  return scopes.some((scope) => {
    const draft = records.get(scope)
    return (
      draft !== undefined &&
      (draft.text !== '' ||
        draft.images.length > 0 ||
        Object.keys(draft.pastedTextFiles ?? {}).length > 0)
    )
  })
    ? 'draft'
    : 'clean'
}
