import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { autoUpdate } from '@floating-ui/dom'

/** As long as a slow double click takes. The phone's cards have the same rule. */
const READ_BEFORE_PRESS_MS = 500

/** A new line or a scrollbar shifts a card a little without another request's answers taking its place. */
const MOVED_PX = 8

type Press = Pick<UIEvent, 'timeStamp' | 'detail'>

/** Whether a press on a request began with its answers on screen, in the same place, for long enough to be
 *  read. Another request's press can otherwise land on them. Callers key the card by request. */
export function useReadBeforePress(
  answersRef: RefObject<HTMLElement | null>
): (press: Press) => boolean {
  const place = useRef({ left: 0, bottom: 0, since: Infinity })
  const pointerDownAt = useRef<number | null>(null)
  const keyDownAt = useRef<number | null>(null)
  const notePlace = useCallback(
    (shownAgain = false) => {
      const rect = answersRef.current?.getBoundingClientRect()
      const { left, bottom } = place.current
      if (
        rect &&
        (shownAgain ||
          Math.abs(rect.left - left) > MOVED_PX ||
          Math.abs(rect.bottom - bottom) > MOVED_PX)
      ) {
        place.current = { left: rect.left, bottom: rect.bottom, since: performance.now() }
      }
    },
    [answersRef]
  )
  useLayoutEffect(() => {
    const answers = answersRef.current
    if (!answers) {
      return
    }
    const noteShown = (): void => notePlace(true)
    noteShown()
    let stopWatchingMoves: (() => void) | undefined
    const visibility = new IntersectionObserver(([entry]) => {
      stopWatchingMoves?.()
      stopWatchingMoves = undefined
      if (entry?.isIntersecting) {
        noteShown()
        stopWatchingMoves = autoUpdate(answers, null, () => notePlace(), {
          ancestorScroll: false,
          ancestorResize: false,
          elementResize: false
        })
      }
    })
    visibility.observe(answers)
    const card = answers.closest<HTMLElement>('[data-native-chat-approval-card]') ?? answers
    const onPointerDown = (event: PointerEvent): void => {
      notePlace()
      pointerDownAt.current = event.timeStamp
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.repeat) {
        keyDownAt.current = event.timeStamp
      }
    }
    // Space clicks after its keyup.
    const onKeyUp = (): void => void setTimeout(() => (keyDownAt.current = null))
    card.addEventListener('pointerdown', onPointerDown, true)
    card.addEventListener('keydown', onKeyDown, true)
    card.addEventListener('keyup', onKeyUp, true)
    document.addEventListener('visibilitychange', noteShown)
    return () => {
      stopWatchingMoves?.()
      visibility.disconnect()
      card.removeEventListener('pointerdown', onPointerDown, true)
      card.removeEventListener('keydown', onKeyDown, true)
      card.removeEventListener('keyup', onKeyUp, true)
      document.removeEventListener('visibilitychange', noteShown)
    }
  }, [answersRef, notePlace])
  return useCallback((press) => {
    // A key's click counts no clicks, and a screen reader's has no press before it.
    const beganAt =
      (press.detail > 0 ? pointerDownAt.current : keyDownAt.current) ?? press.timeStamp
    pointerDownAt.current = null
    return beganAt - place.current.since >= READ_BEFORE_PRESS_MS
  }, [])
}
