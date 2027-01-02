// Input owns departure from following; layout and application writes also produce scroll events.

import { createContext, useCallback, useMemo } from 'react'
import {
  isModifiedScrollKey,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  readerGestureDirection,
  readerGestureLeavesEnd,
  type ReaderGesture
} from './native-chat-autoscroll'
import {
  nativeChatFindGeometry,
  nativeChatFindScrollDelta
} from '../find/native-chat-find-visibility'
import { nativeChatRowDrawnAbove } from '../virtualization/use-native-chat-viewport-align'
import type { NativeChatTranscriptScroll } from './native-chat-transcript-scroll-types'

const READER_SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' '
])

function isEditableTarget(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select') !== null)
  )
}

/** Nested scroll areas own gestures until they can chain into the transcript. */
function gestureReachesTranscript(
  target: EventTarget,
  transcript: HTMLElement,
  direction: -1 | 0 | 1
): boolean {
  if (!(target instanceof Element) || !transcript.contains(target)) {
    return false
  }
  for (
    let element: Element | null = target;
    element && element !== transcript;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element)
    if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') {
      continue
    }
    const canMove =
      direction < 0
        ? element.scrollTop > 0
        : element.scrollTop < element.scrollHeight - element.clientHeight
    if (
      canMove ||
      style.overscrollBehaviorY === 'contain' ||
      style.overscrollBehaviorY === 'none'
    ) {
      return false
    }
  }
  return true
}

function gestureLeavesEnd(gesture: ReaderGesture, transcript: HTMLElement): boolean {
  return readerGestureLeavesEnd(gesture, {
    scrollTop: transcript.scrollTop,
    scrollHeight: transcript.scrollHeight,
    clientHeight: transcript.clientHeight
  })
}

/** The tallest a section can open with its summary still in view at the end of the transcript. */
function disclosureRoomAtEnd(details: HTMLElement, transcript: HTMLElement): number {
  // scrollHeight would count the blank space under a transcript shorter than its viewport.
  const content = transcript.lastElementChild ?? details
  const below = content.getBoundingClientRect().bottom - details.getBoundingClientRect().bottom
  const { paddingBottom, scrollPaddingTop } = getComputedStyle(transcript)
  const insets =
    (Number.parseFloat(paddingBottom) || 0) + (Number.parseFloat(scrollPaddingTop) || 0)
  return transcript.clientHeight - insets - below
}

function openedHeight(details: HTMLElement): number {
  const { top, height } = details.getBoundingClientRect()
  const text = details.ownerDocument.createRange()
  // The opening transition still clips the box, so measure to the last child that draws something.
  for (let child = details.lastChild; child; child = child.previousSibling) {
    text.selectNodeContents(child)
    const box = (child instanceof Element ? child : text).getBoundingClientRect()
    if (box.height > 0) {
      return box.bottom - top
    }
  }
  return height
}

/** How far a height-limited box around the section, such as a folded message, can still grow. */
function enclosingGrowthLimit(details: HTMLElement, transcript: HTMLElement): number {
  let limit = Number.POSITIVE_INFINITY
  for (let box = details.parentElement; box && box !== transcript; box = box.parentElement) {
    const { maxHeight } = getComputedStyle(box)
    if (maxHeight.endsWith('px')) {
      limit = Math.min(limit, Number.parseFloat(maxHeight) - box.getBoundingClientRect().height)
    }
  }
  return limit
}

function leaveEndForMessage(
  button: Element,
  transcript: HTMLElement,
  onLeaveEnd: () => void
): void {
  // Stop any in-flight follow before its next animation frame.
  if (transcript.scrollHeight > transcript.clientHeight) {
    onLeaveEnd()
    return
  }
  // A short transcript may still fit after opening. Keep following in that case.
  requestAnimationFrame(() => {
    if (
      transcript.contains(button) &&
      button.getAttribute('aria-expanded') === 'true' &&
      transcript.scrollHeight > transcript.clientHeight
    ) {
      onLeaveEnd()
    }
  })
}

export function handleHistoryScrollIntent(
  gesture: ReaderGesture | undefined,
  root: HTMLElement | null,
  askForOlder: () => void,
  onTopScrollIntent: () => boolean
): boolean {
  if (!gesture) {
    return false
  }
  const direction = readerGestureDirection(gesture)
  if (direction !== 1) {
    askForOlder()
  }
  if (direction === -1 && root && root.scrollTop <= 1) {
    return onTopScrollIntent()
  }
  return false
}

type ReaderScrollCallbacks = {
  /** No gesture when a find step scrolls for the reader. Returning true handles the gesture without leaving the end. */
  onReaderScroll: (gesture?: ReaderGesture) => boolean | void
  /** The same gesture, for whatever was still moving the transcript to yield to it. */
  onTakeScroll?: () => void
  onLeaveEnd: () => void
  onScrollGesture: (gesture: ReaderGesture) => void
  /** A press or key on the content (opening a row, say): the view becomes the reader's again. */
  onReaderAct?: (event?: React.KeyboardEvent<HTMLDivElement>) => void
}

type NativeChatReaderScrollInputHandlers = Pick<
  React.HTMLAttributes<HTMLDivElement>,
  | 'onWheel'
  | 'onTouchStart'
  | 'onTouchEnd'
  | 'onTouchMove'
  | 'onKeyDown'
  | 'onPointerDown'
  | 'onClick'
  | 'tabIndex'
  | 'role'
>

/** Invalidate pending navigation on input, and detach only when the transcript can move away. */
function nativeChatReaderScrollInputHandlers({
  onReaderAct,
  onReaderScroll,
  onLeaveEnd,
  onScrollGesture
}: ReaderScrollCallbacks): NativeChatReaderScrollInputHandlers {
  let touchY: number | undefined
  const report = (gesture: ReaderGesture, event: React.SyntheticEvent<HTMLDivElement>): void => {
    const transcript = event.currentTarget
    if (gestureReachesTranscript(event.target, transcript, readerGestureDirection(gesture))) {
      if (
        gesture.kind !== 'content-press' &&
        gesture.kind !== 'touch-drag' &&
        onReaderScroll(gesture)
      ) {
        return
      }
      if (gestureLeavesEnd(gesture, transcript)) {
        onLeaveEnd()
      } else {
        onScrollGesture(gesture)
      }
    }
  }
  return {
    tabIndex: 0,
    role: 'region',
    onClick: (event) => {
      const { target, currentTarget } = event
      if (event.defaultPrevented || !(target instanceof Element)) {
        return
      }
      const control = target.closest('a, button, input, select, textarea')
      if (control) {
        if (control.matches('[data-native-chat-message-fold][aria-expanded="false"]')) {
          leaveEndForMessage(control, currentTarget, onLeaveEnd)
        }
        return
      }
      const details = target.closest(
        '.native-chat-markdown details:not([open]) > summary'
      )?.parentElement
      if (details instanceof HTMLDetailsElement) {
        // Read before opening: with reduced motion the boxes have already grown by the next frame.
        const closedHeight = details.getBoundingClientRect().height
        const roomToGrow = Math.max(0, disclosureRoomAtEnd(details, currentTarget) - closedHeight)
        const growthLimit = enclosingGrowthLimit(details, currentTarget)
        requestAnimationFrame(() => {
          if (!details.open || !currentTarget.contains(details)) {
            return
          }
          // Under a pixel is rounding: at a scaled zoom a full box can measure short of its max-height.
          if (Math.min(openedHeight(details) - closedHeight, growthLimit) > roomToGrow + 1) {
            onLeaveEnd()
          }
        })
      }
    },
    onWheel: (event) => {
      if (event.ctrlKey || event.deltaY === 0) {
        return
      }
      report({ kind: 'wheel', deltaY: event.deltaY, zoom: event.ctrlKey }, event)
    },
    onTouchStart: (event) => {
      touchY = event.touches[0]?.clientY
    },
    onTouchEnd: () => {
      touchY = undefined
    },
    onTouchMove: (event) => {
      const next = event.touches[0]?.clientY
      const deltaY = touchY === undefined || next === undefined ? 0 : touchY - next
      touchY = next
      const gesture = { kind: 'touch-drag', deltaY } as const
      onReaderScroll(gesture)
      report(gesture, event)
    },
    onKeyDown: (event) => {
      onReaderAct?.(event)
      if (!READER_SCROLL_KEYS.has(event.key) || isEditableTarget(event.target)) {
        return
      }
      if (
        !isModifiedScrollKey(event) &&
        !event.defaultPrevented &&
        !event.nativeEvent.isComposing
      ) {
        report({ kind: 'key', key: event.key, shift: event.shiftKey }, event)
      }
    },
    // The scrollbar and gutters belong to the scroller itself; a press alone moves nothing.
    onPointerDown: (event) => {
      if (event.target === event.currentTarget) {
        report({ kind: 'scrollbar-press' }, event)
        return
      }
      onReaderAct?.()
      report({ kind: 'content-press' }, event)
    }
  }
}

/** Forward gestures swallowed by embedded surfaces before reaching the transcript. */
export const NativeChatForwardedGestureContext = createContext<
  ((gesture: ReaderGesture) => void) | null
>(null)

export function useNativeChatReaderScrollInput(
  scrollRef: React.RefObject<HTMLElement | null>,
  {
    onReaderScroll: onScrollInput,
    onTakeScroll,
    onLeaveEnd,
    onScrollGesture,
    onReaderAct,
    scrollMessageToTop
  }: ReaderScrollCallbacks & Partial<Pick<NativeChatTranscriptScroll, 'scrollMessageToTop'>>
): {
  scrollerProps: NativeChatReaderScrollInputHandlers
  /** A gesture from a surface the transcript's own handlers never hear: reported where the view is now. */
  forwardedGesture: (gesture: ReaderGesture) => void
  /** A find step moves the transcript for the reader, so it ends following like a gesture. */
  revealFindMatch: (match: Range, bar: DOMRectReadOnly | null) => void
} {
  const onReaderScroll = useCallback(
    (gesture?: ReaderGesture): boolean => {
      const handled = onScrollInput(gesture) === true
      onTakeScroll?.()
      return handled
    },
    [onScrollInput, onTakeScroll]
  )
  const scrollerProps = useMemo(
    () =>
      nativeChatReaderScrollInputHandlers({
        onReaderAct,
        onReaderScroll,
        onLeaveEnd,
        onScrollGesture
      }),
    [onReaderAct, onScrollGesture, onLeaveEnd, onReaderScroll]
  )
  const forwardedGesture = useCallback(
    (gesture: ReaderGesture) => {
      if (gesture.kind === 'content-press') {
        // The same as a press on the transcript's own content: the view becomes the reader's.
        onReaderAct?.()
        const transcript = scrollRef.current
        if (transcript && gestureLeavesEnd(gesture, transcript)) {
          onLeaveEnd()
        } else {
          onScrollGesture(gesture)
        }
        return
      }
      if (onReaderScroll(gesture)) {
        return
      }
      onScrollGesture(gesture)
    },
    [onLeaveEnd, onReaderAct, onScrollGesture, onReaderScroll, scrollRef]
  )
  const revealFindMatch = useCallback(
    (match: Range, bar: DOMRectReadOnly | null) => {
      const transcript = scrollRef.current
      if (!transcript) {
        return
      }
      const geometry = nativeChatFindGeometry(transcript)
      geometry.scrollIntoBoxes(match)
      if (geometry.inView(match, bar)) {
        onTakeScroll?.() // An older jump's hold could push this match out of view.
        return
      }
      const delta = nativeChatFindScrollDelta(match.getBoundingClientRect(), geometry.view(), bar)
      const maxScrollTop = transcript.scrollHeight - transcript.clientHeight
      const target = Math.min(Math.max(transcript.scrollTop + delta, 0), maxScrollTop)
      // A scroll that cannot move fires no scroll event, so nothing would re-arm following.
      if (Math.abs(target - transcript.scrollTop) < 1) {
        return
      }
      onReaderScroll()
      const row = match.startContainer.parentElement?.closest<HTMLElement>(
        '[data-native-chat-window] > [data-index]'
      )
      // Hold the match's row, so older messages landing now cannot move it. Near the end the scroll
      // stays the reader's own, which resumes following.
      if (row && scrollMessageToTop && maxScrollTop - target > NATIVE_CHAT_FOLLOW_REARM_PX) {
        const rowTop = row.getBoundingClientRect().top - nativeChatRowDrawnAbove(row)
        const moved = target - transcript.scrollTop
        scrollMessageToTop(row, 'start', geometry.view().top - rowTop + moved)
        return
      }
      onLeaveEnd()
      transcript.scrollTop = target
    },
    [onLeaveEnd, onReaderScroll, onTakeScroll, scrollMessageToTop, scrollRef]
  )
  return { scrollerProps, forwardedGesture, revealFindMatch }
}

export function useNativeChatHistoryScrollInput({
  navigation,
  transcriptScroll,
  scrollRef,
  askForOlder,
  onTopScrollIntent
}: {
  navigation: { beginNavigation: (fromFind: boolean) => void }
  transcriptScroll: NativeChatTranscriptScroll
  scrollRef: React.RefObject<HTMLElement | null>
  askForOlder: () => void
  onTopScrollIntent: () => boolean
}): (gesture?: ReaderGesture) => boolean {
  return useCallback(
    (gesture?: ReaderGesture): boolean => {
      navigation.beginNavigation(gesture === undefined)
      transcriptScroll.recordReaderScroll()
      const handled = handleHistoryScrollIntent(
        gesture,
        scrollRef.current,
        askForOlder,
        onTopScrollIntent
      )
      if (
        gesture &&
        readerGestureDirection(gesture) === 1 &&
        !transcriptScroll.isFollowingEnd() &&
        transcriptScroll.readerAtEnd()
      ) {
        // A downward gesture after a clamp may have no pixels left to scroll.
        transcriptScroll.scrollToBottom()
      }
      return handled
    },
    [navigation, transcriptScroll, scrollRef, askForOlder, onTopScrollIntent]
  )
}
