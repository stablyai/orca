import { useCallback, useRef } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useNativeChatRailSetting } from './use-native-chat-rail-setting'

const GLIDE_MS = 280
/** The most of a pane that slides past, however far the message is. */
const GLIDE_PANE_SHARE = 0.4

/** Slides the last stretch to a picked message when the person chose "Scroll". The jump is done by
 *  then and only the drawing moves: a far message takes no longer than a near one, and rows measured
 *  on the way cannot bend the landing. */
export function useNativeChatRailGlide(scrollRef: React.RefObject<HTMLElement | null>): {
  /** Notes where the view came to rest, which is where the next pick starts from. */
  rest: () => void
  glide: () => void
  /** Puts the rows where they stand, for a landing that measures them. */
  stop: () => void
} {
  const scrolls = useNativeChatRailSetting('railMotion') === 'scroll'
  const restingTop = useRef(0)
  const running = useRef<Animation[]>([])
  const rest = useCallback(() => {
    restingTop.current = scrollRef.current?.scrollTop ?? 0
  }, [scrollRef])
  const stop = useCallback(() => {
    running.current.forEach((animation) => animation.cancel())
    running.current = []
  }, [])
  const glide = useCallback(() => {
    const scroller = scrollRef.current
    const from = restingTop.current
    // The next pick starts here, even one made before the view is read at rest.
    rest()
    if (!scrolls || !scroller || readPrefersReducedMotion()) {
      return
    }
    const column = scroller.querySelector('[data-native-chat-transcript-column]')
    const travel = scroller.scrollTop - from
    const distance = Math.min(Math.abs(travel), scroller.clientHeight * GLIDE_PANE_SHARE)
    if (!column || distance < 1) {
      return
    }
    stop()
    running.current = [
      // Rows drawn below the column's end would lengthen the scroll and shift a landing at the end.
      column.animate({ overflowY: ['clip', 'clip'] }, GLIDE_MS),
      ...Array.from(column.children, (part) =>
        part.animate(
          { transform: [`translateY(${Math.sign(travel) * distance}px)`, 'none'] },
          { duration: GLIDE_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        )
      )
    ]
  }, [rest, scrollRef, scrolls, stop])
  return { rest, glide, stop }
}
