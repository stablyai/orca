import { useCallback, useRef, useState } from 'react'
import type { NativeChatDiffReveal } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatRailJump } from './use-native-chat-rail-jump-landing'

type NavigationRequest =
  | { kind: 'diff'; target: NativeChatDiffReveal }
  | ({ kind: 'rail'; fromLink?: true } & Omit<NativeChatRailJump, 'signal'>)

type ActiveNavigation =
  | Extract<NavigationRequest, { kind: 'diff' }>
  | (Extract<NavigationRequest, { kind: 'rail' }> & NativeChatRailJump)

export type NativeChatNavigationRequest = {
  revealedDiff: NativeChatDiffReveal | null
  railJump: (NativeChatRailJump & { fromLink?: true }) | null
  /** The one slot the window keeps mounted until the request lands. */
  revealIndex: number
  issue: (request: NavigationRequest | null) => void
  cancelRailJump: () => void
  nextRequestId: () => number
}

/** Read before the window mounts rows, so the request's slot stays drawn. */
export function useNativeChatNavigationRequest(
  slots: readonly NativeChatTranscriptSlot[]
): NativeChatNavigationRequest {
  const [request, setRequest] = useState<ActiveNavigation | null>(null)
  const railController = useRef<AbortController | null>(null)
  const issue = useCallback((next: NavigationRequest | null) => {
    railController.current?.abort()
    railController.current = null
    if (next?.kind === 'rail') {
      const controller = new AbortController()
      railController.current = controller
      setRequest({ ...next, signal: controller.signal })
    } else {
      setRequest(next)
    }
  }, [])
  const cancelRailJump = useCallback(() => {
    if (railController.current) {
      issue(null)
    }
  }, [issue])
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
    cancelRailJump,
    nextRequestId
  }
}
