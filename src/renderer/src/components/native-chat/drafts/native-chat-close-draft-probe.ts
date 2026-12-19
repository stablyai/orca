import type { ChatDraftVerdict } from '../../../../../shared/agent-conversations/agent-chat-draft-probe'
import {
  dirtyScopes,
  hasLocalChange,
  load,
  records,
  refusedScopes,
  unconfirmed
} from './native-chat-composer-draft-memory'
import {
  nativeChatDraftScopeTabId,
  structuredAgentSessionDraftScopeKey,
  structuredAgentSessionIdOfDraftScope
} from './native-chat-draft-scope'

/** 'clean' only once the saved drafts were read and every change saved; anything not yet known is 'unavailable'. */
export function probeNativeChatCloseDraft(
  sessionId: string,
  tabIds: readonly string[]
): ChatDraftVerdict {
  const own = structuredAgentSessionDraftScopeKey(sessionId)
  const tabs = new Set(tabIds)
  const pending = [...records.keys(), ...dirtyScopes, ...unconfirmed.keys(), ...refusedScopes]
  const scopes = [...new Set([own, ...pending])].filter((scope) => {
    const session = structuredAgentSessionIdOfDraftScope(scope)
    return session !== null ? session === sessionId : tabs.has(nativeChatDraftScopeTabId(scope))
  })
  if (
    !load.hydrated ||
    load.gaveUp ||
    scopes.some((scope) => refusedScopes.has(scope) || hasLocalChange(scope))
  ) {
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
