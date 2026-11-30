import { useMemo } from 'react'
import { structuredAgentSessionDraftScopeKey } from '../drafts/native-chat-draft-scope'
import { NativeChatItemAnswerScopeContext } from './native-chat-item-answer-target'

/** The chat a transcript's Needs you cards answer in: the composer's draft for this session. */
export function NativeChatItemAnswerScopeProvider({
  sessionId,
  children
}: {
  sessionId: string
  children: React.ReactNode
}): React.JSX.Element {
  const scope = useMemo(
    () => ({ draftScopeKey: structuredAgentSessionDraftScopeKey(sessionId), sessionId }),
    [sessionId]
  )
  return (
    <NativeChatItemAnswerScopeContext.Provider value={scope}>
      {children}
    </NativeChatItemAnswerScopeContext.Provider>
  )
}
