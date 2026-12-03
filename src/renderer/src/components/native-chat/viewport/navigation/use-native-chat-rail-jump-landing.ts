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

const MAX_FOLD_LANDING_FRAMES = 12
const FOLDED_RAIL_TOP_CLEARANCE_PX = 4

/** Keep the target pinned through both the transcript and the expanded fold's measurements. */
function settleFoldLanding(
  root: HTMLDivElement,
  member: () => HTMLElement | null,
  align: (target: HTMLElement) => void,
  finish: (target: HTMLElement | null) => void
): () => void {
  let remaining = MAX_FOLD_LANDING_FRAMES
  let alignedFrames = -1
  let frame = requestAnimationFrame(check)
  function check(): void {
    const target = member()
    if (target) {
      const top = target.getBoundingClientRect().top - root.getBoundingClientRect().top
      const end = Math.max(0, root.scrollHeight - root.clientHeight)
      const goal = Math.min(Math.max(0, root.scrollTop + top - FOLDED_RAIL_TOP_CLEARANCE_PX), end)
      if (alignedFrames >= 0 && Math.abs(root.scrollTop - goal) <= 1) {
        alignedFrames += 1
      } else {
        align(target)
        alignedFrames = 0
      }
    } else {
      alignedFrames = -1
    }
    if (alignedFrames === 2 || --remaining === 0) {
      finish(target)
      return
    }
    frame = requestAnimationFrame(check)
  }
  return () => cancelAnimationFrame(frame)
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
    const targetOf = (): HTMLElement | null => {
      const row = nativeChatTranscriptSlotRow(root, index)
      return memberId
        ? (row?.querySelector<HTMLElement>(
            `[data-native-chat-bot-fold-member="${CSS.escape(memberId)}"]`
          ) ?? null)
        : row
    }
    const finish = (target: HTMLElement | null): void => {
      servicedRef.current = railJump.requestId
      if (target) {
        if (memberId) {
          target.focus({ preventScroll: true })
        }
        onActivate(railJump.messageId)
      }
      if (!railJump.signal.aborted) {
        release(null)
      }
    }
    let cancelFoldLanding: (() => void) | undefined
    const align = (target: HTMLElement): void =>
      scrollMessageToTop(
        target,
        'start',
        memberId ? -FOLDED_RAIL_TOP_CLEARANCE_PX : railJump.offset
      )
    const land = (): boolean => {
      const target = targetOf()
      if (!target) {
        return false
      }
      onScroll?.()
      if (memberId) {
        cancelFoldLanding = settleFoldLanding(root, targetOf, align, finish)
      } else {
        align(target)
        finish(target)
      }
      return true
    }
    // Keep the virtualizer pin while the fold mounts its requested member.
    const observer = land()
      ? null
      : new MutationObserver(() => {
          if (!railJump.signal.aborted && land()) {
            observer?.disconnect()
          }
        })
    observer?.observe(root, { childList: true, subtree: true })
    const cancel = (): void => {
      observer?.disconnect()
      cancelFoldLanding?.()
    }
    railJump.signal.addEventListener('abort', cancel, { once: true })
    return () => {
      railJump.signal.removeEventListener('abort', cancel)
      cancel()
    }
  }, [isVisible, onActivate, onScroll, railJump, release, scrollMessageToTop, scrollRef, slots])
}
