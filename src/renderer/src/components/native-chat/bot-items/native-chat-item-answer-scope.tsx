import { useId, useLayoutEffect, useMemo } from 'react'
import {
  NativeChatItemAnswerScopeContext,
  setNativeChatItemAnswerTarget,
  useNativeChatItemAnswerTarget,
  type NativeChatItemAnswerScope
} from './native-chat-item-answer-target'

export function useNativeChatItemAnswerPane(
  sessionId: string,
  { conversationKey }: { conversationKey: string },
  focusComposer: () => void
): NativeChatItemAnswerScope {
  const id = useId()
  const draftScopeKey = `item-answer-pane:${id}:${sessionId}:${conversationKey}`
  const target = useNativeChatItemAnswerTarget(draftScopeKey)
  useLayoutEffect(() => {
    if (target) {
      focusComposer()
    }
  }, [focusComposer, target])
  useLayoutEffect(() => () => setNativeChatItemAnswerTarget(draftScopeKey, null), [draftScopeKey])
  return useMemo(
    () => ({ sessionId, draftScopeKey, focusComposer }),
    [sessionId, draftScopeKey, focusComposer]
  )
}

/** The chat a transcript's Needs you cards answer in: the composer's draft for this session. */
export function NativeChatItemAnswerScopeProvider({
  scope,
  children
}: {
  scope: NativeChatItemAnswerScope
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <NativeChatItemAnswerScopeContext.Provider value={scope}>
      {children}
    </NativeChatItemAnswerScopeContext.Provider>
  )
}
