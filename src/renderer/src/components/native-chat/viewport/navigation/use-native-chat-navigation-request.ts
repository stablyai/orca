import { useCallback, useRef, useState } from 'react'
import type { NativeChatDiffReveal } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

type NavigationRequest =
  | { kind: 'diff'; target: NativeChatDiffReveal }
  | { kind: 'rail'; messageId: string; requestId: number; fromLink?: true; offset?: number }

export type NativeChatNavigationRequest = {
  revealedDiff: NativeChatDiffReveal | null
  railJump: { messageId: string; requestId: number; fromLink?: true; offset?: number } | null
  /** The one slot the window keeps mounted until the request lands. */
  revealIndex: number
  issue: (request: NavigationRequest | null) => void
  nextRequestId: () => number
}

export function useNativeChatNavigationRequest(
  slots: readonly NativeChatTranscriptSlot[]
): NativeChatNavigationRequest {
  const [request, issue] = useState<NavigationRequest | null>(null)
  const sequence = useRef(0)
  const nextRequestId = useCallback(() => {
    sequence.current += 1
    return sequence.current
  }, [])
  const revealedDiff = request?.kind === 'diff' ? request.target : null
  const railJump = request?.kind === 'rail' ? request : null
  const revealIndex = nativeChatSlotIndexOf(slots, railJump?.messageId ?? revealedDiff?.messageId)
  return {
    revealedDiff,
    railJump,
    revealIndex,
    issue,
    nextRequestId
  }
}
