import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatDiffReveal } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatRailJump } from './use-native-chat-rail-jump-landing'

type NavigationRequest =
  | { kind: 'diff'; target: NativeChatDiffReveal }
  | ({ kind: 'rail'; fromLink?: true } & Omit<NativeChatRailJump, 'signal'>)

type ActiveNavigation =
  | Extract<NavigationRequest, { kind: 'diff' }>
  | (Extract<NavigationRequest, { kind: 'rail' }> & NativeChatRailJump & { owner: string })

export type NativeChatNavigationRequest = {
  ownerKey: string
  revealedDiff: NativeChatDiffReveal | null
  railJump: (NativeChatRailJump & { fromLink?: true }) | null
  /** The one slot the window keeps mounted until the request lands. */
  revealIndex: number
  issue: (request: NavigationRequest | null) => () => boolean
  cancelRailJump: () => void
  nextRequestId: () => number
}

/** Read before the window mounts rows, so the request's slot stays drawn. */
export function useNativeChatNavigationRequest(
  slots: readonly NativeChatTranscriptSlot[],
  transcriptKey: string,
  isVisible: boolean
): NativeChatNavigationRequest {
  const { tabId, conversation } = useContext(NativeChatViewTabContext) ?? {}
  const ownerKey = useMemo(
    () => JSON.stringify([tabId, conversation, transcriptKey]),
    [tabId, conversation, transcriptKey]
  )
  const [request, setRequest] = useState<ActiveNavigation | null>(null)
  const railController = useRef<{ owner: string; controller: AbortController } | null>(null)
  const owner = isVisible ? ownerKey : null
  useLayoutEffect(() => {
    return () => {
      const active = railController.current
      if (active?.owner === owner) {
        railController.current = null
        active.controller.abort()
      }
    }
  }, [owner])
  const issue = useCallback(
    (next: NavigationRequest | null): (() => boolean) => {
      railController.current?.controller.abort()
      railController.current = null
      if (next?.kind === 'rail') {
        if (owner === null) {
          next.onSettled?.(false)
          setRequest(null)
          return () => false
        }
        const controller = new AbortController()
        let settled = false
        const report = next.onSettled
          ? (landed: boolean) => {
              if (settled) {
                return
              }
              settled = true
              next.onSettled?.(landed)
            }
          : undefined
        if (report) {
          controller.signal.addEventListener('abort', () => report(false), { once: true })
        }
        railController.current = { owner, controller }
        setRequest({
          ...next,
          ...(report ? { onSettled: report } : {}),
          owner,
          signal: controller.signal
        })
        return () => {
          if (railController.current?.controller !== controller) {
            return false
          }
          railController.current = null
          controller.abort()
          setRequest(null)
          return true
        }
      }
      setRequest(next)
      return () => false
    },
    [owner]
  )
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
  // A reused list must drop the pin before its new rows run their layout effects.
  const railJump =
    request?.kind === 'rail' && request.owner === owner && !request.signal.aborted ? request : null
  const revealIndex = nativeChatSlotIndexOf(slots, railJump?.messageId ?? revealedDiff?.messageId)
  return {
    ownerKey,
    revealedDiff,
    railJump,
    revealIndex,
    issue,
    cancelRailJump,
    nextRequestId
  }
}
