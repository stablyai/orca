import { useState } from 'react'
import type { JSONContent } from '@tiptap/react'
import { readNativeChatDraftSnapshot } from '../../drafts/native-chat-draft-views'
import { openingPromptContent } from './native-chat-prompt-document-text'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'

/** Resets prompt text-position tracking and opening draft snapshot when a surviving editor swaps scopes. */
export function useNativeChatPromptOpeningState(
  scopeKey: string | undefined,
  initialValue: string,
  imageChips: boolean
): {
  textPositions: ReturnType<typeof createPromptTextPositionTracking>
  snapshot: ReturnType<typeof readNativeChatDraftSnapshot>
  initialContent: JSONContent
} {
  const [state, setState] = useState(() => {
    const snapshot = readNativeChatDraftSnapshot(scopeKey, initialValue)
    return {
      scopeKey,
      imageChips,
      tracking: createPromptTextPositionTracking(),
      snapshot,
      content: openingPromptContent(snapshot?.document, initialValue, imageChips)
    }
  })
  let current = state
  if (state.scopeKey !== scopeKey || state.imageChips !== imageChips) {
    const snapshot = readNativeChatDraftSnapshot(scopeKey, initialValue)
    current = {
      scopeKey,
      imageChips,
      tracking: createPromptTextPositionTracking(),
      snapshot,
      content: openingPromptContent(snapshot?.document, initialValue, imageChips)
    }
    setState(current)
  }
  return {
    textPositions: current.tracking,
    snapshot: current.snapshot,
    initialContent: current.content
  }
}
