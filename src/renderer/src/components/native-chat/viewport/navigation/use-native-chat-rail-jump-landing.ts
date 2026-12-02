// Pin before layout; scrollMessageToTop releases the bottom pin so streaming cannot undo the jump; release once to avoid repeated scrolling or blocking diff reveals.

import { useLayoutEffect, useRef } from 'react'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { botUpdateMemberIds } from '../../conversation/slots/native-chat-bot-chat-folds'

export type NativeChatRailJump = {
  messageId: string
  requestId: number
  offset?: number
  signal: AbortSignal
}

/** The transcript window's own slot row; an expanded tool run nests rows with the same `data-index`. */
export function nativeChatTranscriptSlotRow(
  scrollRoot: HTMLElement | null,
  index: number
): HTMLElement | null {
  const transcriptWindow = scrollRoot?.querySelector('[data-native-chat-window]')
  for (const child of transcriptWindow?.children ?? []) {
    if (child instanceof HTMLElement && child.dataset.index === String(index)) {
      return child
    }
  }
  return null
}

export function useNativeChatRailJumpLanding({
  railJump,
  slots,
  scrollRef,
  isVisible,
  scrollMessageToTop,
  onActivate,
  onScroll,
  release
}: {
  railJump: NativeChatRailJump | null
  slots: readonly NativeChatTranscriptSlot[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  isVisible: boolean
  scrollMessageToTop: (element: HTMLElement, edge?: 'start', inset?: number) => void
  onActivate: (id: string) => void
  onScroll?: () => void
  release: (request: null) => void
}): void {
  const servicedRef = useRef(0)
  useLayoutEffect(() => {
    const root = scrollRef.current
    if (
      !isVisible ||
      !root ||
      railJump === null ||
      railJump.signal.aborted ||
      servicedRef.current === railJump.requestId
    ) {
      return
    }
    const index = nativeChatSlotIndexOf(slots, railJump.messageId)
    // The message left the transcript: nothing to scroll to or light.
    if (index < 0) {
      release(null)
      return
    }
    const slot = slots[index]
    const memberId =
      railJump.offset === undefined && slot?.kind === 'message'
        ? slot.updates?.find((update) => botUpdateMemberIds(update).includes(railJump.messageId))
            ?.id
        : undefined
    const land = (): boolean => {
      const row = nativeChatTranscriptSlotRow(root, index)
      const target = memberId
        ? row?.querySelector<HTMLElement>(
            `[data-native-chat-bot-fold-member="${CSS.escape(memberId)}"]`
          )
        : row
      if (!target) {
        return false
      }
      servicedRef.current = railJump.requestId
      onScroll?.()
      scrollMessageToTop(target, 'start', railJump.offset)
      if (memberId) {
        target.focus({ preventScroll: true })
      }
      onActivate(railJump.messageId)
      if (!railJump.signal.aborted) {
        release(null)
      }
      return true
    }
    if (land()) {
      return
    }
    // Keep the virtualizer pin while the fold mounts its requested member.
    const observer = new MutationObserver(() => {
      if (!railJump.signal.aborted && land()) {
        disconnect()
      }
    })
    const disconnect = (): void => observer.disconnect()
    observer.observe(root, { childList: true, subtree: true })
    railJump.signal.addEventListener('abort', disconnect, { once: true })
    return () => {
      railJump.signal.removeEventListener('abort', disconnect)
      disconnect()
    }
  }, [isVisible, onActivate, onScroll, railJump, release, scrollMessageToTop, scrollRef, slots])
}
