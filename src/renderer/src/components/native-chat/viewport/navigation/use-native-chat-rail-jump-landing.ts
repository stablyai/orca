// Pin before layout; scrollMessageToTop releases the bottom pin so streaming cannot undo the jump; release once to avoid repeated scrolling or blocking diff reveals.

import { useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { botUpdateMemberIds } from '../../conversation/slots/native-chat-bot-chat-folds'

export type NativeChatRailJump = {
  messageId: string
  requestId: number
  offset?: number
  highlight?: true
  botQuestion?: { itemUid: string; questionId: string }
  onLanded?: () => void
  onFailed?: () => void
  signal: AbortSignal
}

const MAX_LANDING_FRAMES = 12
const FOLDED_RAIL_TOP_CLEARANCE_PX = 4

// Releasing the virtualizer pin can remount a distant row before the first paint.
function highlightRailMessage(root: HTMLElement, selector: string): () => void {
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

/** Keep the target pinned while the transcript, just shown again or unfolding, measures its rows. */
function settleLanding(
  root: HTMLDivElement,
  find: () => HTMLElement | null,
  clearance: number,
  align: (target: HTMLElement) => void,
  finish: (target: HTMLElement | null) => void
): () => void {
  let remaining = MAX_LANDING_FRAMES
  let alignedFrames = -1
  let frame = requestAnimationFrame(check)
  function check(): void {
    const target = find()
    if (target) {
      const top = target.getBoundingClientRect().top - root.getBoundingClientRect().top
      const end = Math.max(0, root.scrollHeight - root.clientHeight)
      const goal = Math.min(Math.max(0, root.scrollTop + top - clearance), end)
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

function waitForLanding(
  root: HTMLElement,
  signal: AbortSignal,
  land: () => boolean,
  fail: () => void,
  hasDeadline: boolean
): () => void {
  let active = true
  let cancelDeadline = (): void => {}
  const observer = new MutationObserver(() => {
    if (active && !signal.aborted && land()) {
      stop()
    }
  })
  function stop(): void {
    if (!active) {
      return
    }
    active = false
    observer.disconnect()
    cancelDeadline()
  }
  observer.observe(root, { childList: true, subtree: true })
  if (!hasDeadline) {
    return stop
  }
  const timer = setTimeout(() => {
    if (!active || signal.aborted) {
      return
    }
    stop()
    fail()
  }, 5000)
  cancelDeadline = () => clearTimeout(timer)
  return () => {
    clearTimeout(timer)
    stop()
  }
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
  const missingQuestion =
    !!railJump?.botQuestion &&
    (slot?.kind !== 'message' ||
      !slot.drawsMessage ||
      !slot.needsYou?.some(
        (ask) =>
          ask.uid === railJump.botQuestion?.itemUid &&
          ask.questionId === railJump.botQuestion?.questionId
      ))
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
    if (landed && !jump.signal.aborted) {
      onActivate(jump.messageId)
      jump.onLanded?.()
    } else if (!landed && !jump.signal.aborted) {
      jump.onFailed?.()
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
    if (index < 0 || missingQuestion) {
      complete(railJump, false)
      return
    }
    const memberSelector = memberId
      ? `[data-native-chat-bot-fold-member="${CSS.escape(memberId)}"]`
      : null
    const questionSelector = railJump.botQuestion
      ? `[data-bot-needs-you-item="${CSS.escape(railJump.botQuestion.itemUid)}"][data-bot-needs-you-question="${CSS.escape(railJump.botQuestion.questionId)}"]`
      : null
    const targetOf = (): HTMLElement | null => {
      const row = nativeChatTranscriptSlotRow(root, index)
      const selector = questionSelector ?? memberSelector
      return selector ? (row?.querySelector<HTMLElement>(selector) ?? null) : row
    }
    const finish = (target: HTMLElement | null): void => {
      if (target && memberId) {
        target.focus({ preventScroll: true })
      }
      if (target && railJump.highlight) {
        cancelHighlight.current?.()
        cancelHighlight.current = highlightRailMessage(
          root,
          (questionSelector
            ? `[data-native-chat-message-id="${CSS.escape(railJump.messageId)}"] ${questionSelector}`
            : null) ??
            memberSelector ??
            `[data-native-chat-message-id="${CSS.escape(railJump.messageId)}"]`
        )
      }
      complete(railJump, target !== null)
    }
    let cancelSettling: (() => void) | undefined
    const align = (target: HTMLElement): void =>
      alignRow(target, memberId ? -FOLDED_RAIL_TOP_CLEARANCE_PX : railJump.offset)
    const land = (): boolean => {
      const target = targetOf()
      if (!target) {
        return false
      }
      notifyScroll()
      if (memberId || questionSelector) {
        const clearance = memberId ? FOLDED_RAIL_TOP_CLEARANCE_PX : 0
        cancelSettling = settleLanding(root, targetOf, clearance, align, finish)
      } else {
        align(target)
        finish(target)
      }
      return true
    }
    // Keep the virtualizer pin while the fold mounts its requested member.
    const stopWait = land()
      ? undefined
      : waitForLanding(
          root,
          railJump.signal,
          land,
          () => complete(railJump, false),
          !!railJump.botQuestion
        )
    const cancel = (): void => {
      stopWait?.()
      cancelSettling?.()
    }
    railJump.signal.addEventListener('abort', cancel, { once: true })
    return () => {
      railJump.signal.removeEventListener('abort', cancel)
      cancel()
    }
  }, [index, isVisible, memberId, missingQuestion, railJump, scrollRef])
}
