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
  const place = useRef({ left: 0, bottom: 0, since: 0 })
  const pointerDownAt = useRef<number | null>(null)
  const notePlace = useCallback(
    (shownAgain = false) => {
      const { left = 0, bottom = 0 } = answersRef.current?.getBoundingClientRect() ?? {}
      if (
        shownAgain ||
        Math.abs(left - place.current.left) > MOVED_PX ||
        Math.abs(bottom - place.current.bottom) > MOVED_PX
      ) {
        place.current = { left, bottom, since: performance.now() }
      }
    },
    [answersRef]
  )
  const wasReadAt = useCallback(
    (time: number) => time - place.current.since >= READ_BEFORE_PRESS_MS,
    []
  )
  useLayoutEffect(() => {
    const noteShown = (): void => notePlace(true)
    noteShown()
    const answers = answersRef.current
    if (!answers) {
      return
    }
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
    // An open dialog covers the card, and a workbench can be hidden yet painted: neither ends an intersection.
    // The dialog's own mark is on the body: it leaves live regions, and all around them, out of aria-hidden.
    const isCovered = (): boolean =>
      document.body.style.pointerEvents === 'none' ||
      answers.closest('[inert], [aria-hidden="true"]') !== null
    let coveredAt = isCovered() ? performance.now() : null
    const covers = new MutationObserver(() => {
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
      notePlace()
      pointerDownAt.current = event.timeStamp
    }
    // Space clicks at its keyup, so an early press is refused here: no key is remembered, whose keyup could get lost.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key === ' ' &&
        event.target instanceof HTMLButtonElement &&
        !wasReadAt(event.timeStamp)
      ) {
        event.preventDefault()
      }
    }
    card.addEventListener('pointerdown', onPointerDown, true)
    card.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('visibilitychange', noteShown)
    return () => {
      stopWatchingMoves?.()
      visibility.disconnect()
      covers.disconnect()
      card.removeEventListener('pointerdown', onPointerDown, true)
      card.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('visibilitychange', noteShown)
    }
  }, [answersRef, notePlace, wasReadAt])
  return useCallback(
    (press) => {
      // A key's or a screen reader's click counts no clicks, and must not wait on an earlier pointer press.
      const beganAt = (press.detail > 0 ? pointerDownAt.current : null) ?? press.timeStamp
      pointerDownAt.current = null
      return wasReadAt(beganAt)
    },
    [wasReadAt]
  )
}
