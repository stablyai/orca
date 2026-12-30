import { useLayoutEffect, useState } from 'react'
import type { JSONContent } from '@tiptap/react'
import { readNativeChatDraftSnapshot } from '@/store/native-chat/drafts/native-chat-draft-views'
import { openingPromptContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'

/** Resets prompt text-position tracking and opening draft snapshot when a surviving editor swaps scopes. */
export function useNativeChatPromptOpeningState(
  scopeKey: string | undefined,
  initialValue: string
): {
  textPositions: ReturnType<typeof createPromptTextPositionTracking>
  snapshot: ReturnType<typeof readNativeChatDraftSnapshot>
  initialContent: JSONContent
} {
  const [state, setState] = useState(() => {
    const snapshot = readNativeChatDraftSnapshot(scopeKey, initialValue)
    return {
      scopeKey,
      tracking: createPromptTextPositionTracking(),
      snapshot,
      content: openingPromptContent(snapshot?.document, initialValue)
    }
  })
  let current = state
  if (state.scopeKey !== scopeKey) {
    const snapshot = readNativeChatDraftSnapshot(scopeKey, initialValue)
    current = {
      scopeKey,
      tracking: createPromptTextPositionTracking(),
      snapshot,
      content: openingPromptContent(snapshot?.document, initialValue)
    }
    setState(current)
  }
  useLayoutEffect(() => current.tracking.clear, [current.tracking])
  return {
    textPositions: current.tracking,
    snapshot: current.snapshot,
    initialContent: current.content
  }
}
