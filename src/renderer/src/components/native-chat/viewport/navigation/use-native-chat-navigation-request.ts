import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatDiffReveal } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'
import type {
  NativeChatRailJump,
  NativeChatRailJumpSettleReason
} from './use-native-chat-rail-jump-landing'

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
  const railController = useRef<{
    owner: string
    controller: AbortController
    abort: (reason: NativeChatRailJumpSettleReason) => void
  } | null>(null)
  const owner = isVisible ? ownerKey : null
  const clearActiveRail = useCallback((reason: NativeChatRailJumpSettleReason) => {
    const active = railController.current
    if (!active) {
      return
    }
    railController.current = null
    active.abort(reason)
  }, [])
  useLayoutEffect(() => {
    return () => {
      const active = railController.current
      if (active?.owner === owner) {
        railController.current = null
        active.abort('aborted')
      }
    }
  }, [owner])
  const issue = useCallback(
    (next: NavigationRequest | null): (() => boolean) => {
      clearActiveRail(next !== null ? 'superseded' : 'aborted')
      if (next?.kind === 'rail') {
        if (owner === null) {
          next.onSettled?.(false, 'aborted')
          setRequest(null)
          return () => false
        }
        const controller = new AbortController()
        let settled = false
        let abortReason: NativeChatRailJumpSettleReason = 'aborted'
        const report = next.onSettled
          ? (landed: boolean, reason?: NativeChatRailJumpSettleReason) => {
              if (settled) {
                return
              }
              settled = true
              next.onSettled?.(landed, reason)
            }
          : undefined
        if (report) {
          controller.signal.addEventListener('abort', () => report(false, abortReason), {
            once: true
          })
        }
        const abort = (reason: NativeChatRailJumpSettleReason): void => {
          abortReason = reason
          controller.abort()
        }
        railController.current = { owner, controller, abort }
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
          abort('aborted')
          setRequest(null)
          return true
        }
      }
      setRequest(next)
      return () => false
    },
    [clearActiveRail, owner]
  )
  const cancelRailJump = useCallback(() => {
    if (railController.current) {
      clearActiveRail('superseded')
      setRequest(null)
    }
  }, [clearActiveRail])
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
