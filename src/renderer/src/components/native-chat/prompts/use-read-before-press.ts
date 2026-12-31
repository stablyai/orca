import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { autoUpdate } from '@floating-ui/dom'

/** As long as a slow double click takes. */
const READ_BEFORE_PRESS_MS = 500

/** A new line or a scrollbar shifts a card a little without another request's answers taking its place. */
const MOVED_PX = 8

type Press = Pick<UIEvent, 'timeStamp' | 'detail'>

/** Whether a press on a request began with its answers on screen, in the same place, for long enough to be
 *  read. Another request's press can otherwise land on them. Callers key the card by request. */
export function useReadBeforePress(
  answersRef: RefObject<HTMLElement | null>
): (press: Press, cardOnly?: boolean) => boolean {
  const shownAt = useRef(0)
  const place = useRef({ left: 0, bottom: 0, since: 0 })
  // A stalled window takes presses on a card it has not drawn yet, while the person still sees the last one.
  const isDrawn = useRef(false)
  const pointerDownAt = useRef<number | null>(null)
  const notePlace = useCallback(
    (shownAt?: number) => {
      const { left = 0, bottom = 0 } = answersRef.current?.getBoundingClientRect() ?? {}
      if (
        Math.abs(left - place.current.left) > MOVED_PX ||
        Math.abs(bottom - place.current.bottom) > MOVED_PX
      ) {
        place.current = { left, bottom, since: performance.now() }
      } else if (shownAt !== undefined) {
        place.current = { left, bottom, since: Math.max(place.current.since, shownAt) }
      }
    },
    [answersRef]
  )
  const wasReadAt = useCallback(
    (time: number) => isDrawn.current && time - place.current.since >= READ_BEFORE_PRESS_MS,
    []
  )
  useLayoutEffect(() => {
    const answers = answersRef.current
    if (!answers) {
      return
    }
    let stopWatchingMoves: (() => void) | undefined
    const noteShownAt = (at: number): void => {
      shownAt.current = Math.max(shownAt.current, at)
      notePlace(at)
    }
    const noteVisibility = (entries: IntersectionObserverEntry[]): void => {
      const entry = entries.at(-1)
      if (!entry) {
        return
      }
      stopWatchingMoves?.()
      stopWatchingMoves = undefined
      // Any report means a frame was drawn: a screen reader presses cards that are not scrolled into view.
      isDrawn.current = true
      if (entry.isIntersecting) {
        // When it was drawn: a busy window reports that late, and the person has been reading since.
        noteShownAt(entry.time)
        stopWatchingMoves = autoUpdate(answers, null, () => notePlace(), {
          ancestorScroll: false,
          ancestorResize: false,
          elementResize: false
        })
      }
    }
    const visibility = new IntersectionObserver(noteVisibility)
    // A press can overtake the report that the card was drawn.
    const catchUp = (): void => noteVisibility(visibility.takeRecords())
    const noteShown = (): void => {
      catchUp()
      noteShownAt(performance.now())
      isDrawn.current = false
      visibility.disconnect()
      visibility.observe(answers)
    }
    noteShown()
    // An open dialog covers the card, and a workbench can be hidden yet painted: neither ends an intersection.
    // The dialog's own mark is on the body: it leaves live regions, and all around them, out of aria-hidden.
    const isCovered = (): boolean =>
      document.body.style.pointerEvents === 'none' ||
      answers.closest('[inert], [aria-hidden="true"]') !== null
    let coveredAt = isCovered() ? performance.now() : null
    const covers = new MutationObserver(() => {
      catchUp()
      const covered = isCovered()
      // A request already read before it was covered stays read.
      if (!covered && coveredAt !== null && !wasReadAt(coveredAt)) {
        noteShown()
      }
      coveredAt = covered ? (coveredAt ?? performance.now()) : null
    })
    covers.observe(document, { subtree: true, attributeFilter: ['inert', 'aria-hidden'] })
    covers.observe(document.body, { attributeFilter: ['style'] })
    const card = answers.closest<HTMLElement>('[data-native-chat-approval-card]') ?? answers
    const onPointerDown = (event: PointerEvent): void => {
      catchUp()
      notePlace()
      pointerDownAt.current = event.timeStamp
    }
    // Space clicks at its keyup, so an early press is refused here: no key is remembered, whose keyup could get lost.
    const onKeyDown = (event: KeyboardEvent): void => {
      catchUp()
      if (
        event.key === ' ' &&
        event.target instanceof Element &&
        event.target.closest('[data-answers-request], [data-native-chat-question-option]') &&
        !wasReadAt(event.timeStamp)
      ) {
        event.preventDefault()
      }
    }
    card.addEventListener('pointerdown', onPointerDown, true)
    card.addEventListener('keydown', onKeyDown, true)
    card.addEventListener('click', catchUp, true)
    document.addEventListener('visibilitychange', noteShown)
    return () => {
      stopWatchingMoves?.()
      visibility.disconnect()
      covers.disconnect()
      card.removeEventListener('pointerdown', onPointerDown, true)
      card.removeEventListener('keydown', onKeyDown, true)
      card.removeEventListener('click', catchUp, true)
      document.removeEventListener('visibilitychange', noteShown)
    }
  }, [answersRef, notePlace, wasReadAt])
  return useCallback(
    (press, cardOnly = false) => {
      // A key's or a screen reader's click counts no clicks, and must not wait on an earlier pointer press.
      const beganAt = (press.detail > 0 ? pointerDownAt.current : null) ?? press.timeStamp
      pointerDownAt.current = null
      // Words, picks or steps taken on this card can move it: later presses only need the card itself read.
      return cardOnly
        ? isDrawn.current && beganAt - shownAt.current >= READ_BEFORE_PRESS_MS
        : wasReadAt(beganAt)
    },
    [wasReadAt]
  )
}
