// Pin before layout; scrollMessageToTop releases the bottom pin so streaming cannot undo the jump; release once to avoid repeated scrolling or blocking diff reveals.

import { useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { botUpdateMemberIds } from '../../conversation/slots/native-chat-bot-chat-folds'

export type NativeChatRailJump = {
  messageId: string
  requestId: number
  offset?: number
  /** Lands on this one of the message's Needs you rows. */
  askIndex?: number
  highlight?: true
  signal: AbortSignal
}

const MAX_LANDING_FRAMES = 12
const FOLDED_RAIL_TOP_CLEARANCE_PX = 4

function askRow(row: HTMLElement, askIndex: number | undefined): HTMLElement | undefined {
  return askIndex === undefined
    ? undefined
    : row.querySelectorAll<HTMLElement>('[data-bot-needs-you]')[askIndex]
}

// Releasing the virtualizer pin can remount a distant row before the first paint.
function highlightRailMessage(
  root: HTMLElement,
  selector: string,
  askIndex: number | undefined
): () => void {
  let animation: Animation | undefined
  let remaining = MAX_LANDING_FRAMES
  let frame = requestAnimationFrame(paint)
  function paint(): void {
    const row = root.querySelector<HTMLElement>(selector)
    if (!row) {
      if (--remaining > 0) {
        frame = requestAnimationFrame(paint)
      }
      return
    }
    // An ask's slot is shortened by its row gaps, so its ring goes around the rows themselves.
    const target =
      askRow(row, askIndex) ??
      row.querySelector<HTMLElement>('[data-native-chat-user-bubble]') ??
      row.querySelector('[data-bot-needs-you]')?.parentElement ??
      row
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const ring = { outline: '2px solid var(--color-theme-accent)', outlineOffset: '-2px' }
    animation = target.animate?.(
      [ring, { ...ring, offset: 0.4 }, { ...ring, outlineColor: 'transparent' }],
      { duration: 1500, easing: reduced ? 'step-end' : 'linear' }
    )
    if (animation) {
      animation.onfinish = () => {
        animation = undefined
      }
    }
  }
  return () => {
    cancelAnimationFrame(frame)
    animation?.cancel()
  }
}

/** Keep the target pinned through both the transcript and the expanded fold's measurements. */
function settleFoldLanding(
  root: HTMLDivElement,
  member: () => HTMLElement | null,
  align: (target: HTMLElement) => void,
  finish: (target: HTMLElement | null) => void
): () => void {
  let remaining = MAX_LANDING_FRAMES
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
  const cancelHighlight = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => () => cancelHighlight.current?.(), [isVisible, scrollRef])
  const index = nativeChatSlotIndexOf(slots, railJump?.messageId)
  const slot = slots[index]
  const updates =
    railJump?.offset === undefined && slot?.kind === 'message' ? slot.updates : undefined
  const messageId = railJump?.messageId
  const memberId = useMemo(
    () =>
      updates?.find((update) => messageId && botUpdateMemberIds(update).includes(messageId))?.id,
    [messageId, updates]
  )
  const alignRow = useEffectEvent((target: HTMLElement, offset: number | undefined) =>
    scrollMessageToTop(target, 'start', offset)
  )
  const notifyScroll = useEffectEvent(() => onScroll?.())
  const complete = useEffectEvent((jump: NativeChatRailJump, landed: boolean) => {
    servicedRef.current = jump.requestId
    if (landed) {
      onActivate(jump.messageId)
    }
    if (!jump.signal.aborted) {
      release(null)
    }
  })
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
    // The message left the transcript: nothing to scroll to or light.
    if (index < 0) {
      complete(railJump, false)
      return
    }
    const memberSelector = memberId
      ? `[data-native-chat-bot-fold-member="${CSS.escape(memberId)}"]`
      : null
    const targetOf = (): HTMLElement | null => {
      const row = nativeChatTranscriptSlotRow(root, index)
      return memberSelector ? (row?.querySelector<HTMLElement>(memberSelector) ?? null) : row
    }
    const finish = (target: HTMLElement | null): void => {
      if (target && memberId) {
        target.focus({ preventScroll: true })
      }
      if (target && railJump.highlight) {
        cancelHighlight.current?.()
        cancelHighlight.current = highlightRailMessage(
          root,
          memberSelector ?? `[data-native-chat-message-id="${CSS.escape(railJump.messageId)}"]`,
          railJump.askIndex
        )
      }
      complete(railJump, target !== null)
    }
    let cancelFoldLanding: (() => void) | undefined
    const align = (target: HTMLElement): void => {
      const ask = askRow(target, railJump.askIndex)
      // From the slot's own top, so the virtualizer still corrects the landing by index.
      const askOffset =
        ask && railJump.askIndex
          ? ask.getBoundingClientRect().top - target.getBoundingClientRect().top
          : railJump.offset
      alignRow(target, memberId ? -FOLDED_RAIL_TOP_CLEARANCE_PX : askOffset)
    }
    const land = (): boolean => {
      const target = targetOf()
      if (!target) {
        return false
      }
      notifyScroll()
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
  }, [index, isVisible, memberId, railJump, scrollRef])
}
