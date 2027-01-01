import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { View } from 'react-native'
import { pressLandedAt } from '../../platform/repeat-tap'
import { SECOND_TAP_MS } from '../motion/sheet-motion-values'
import { HoldTapsContext } from './tap-hold'

/** True while covered and just after, so a double tap's second half can't close what was underneath. */
export function useJustUncovered(covered: boolean): boolean {
  const [held, setHeld] = useState(covered)
  if (covered && !held) {
    setHeld(true)
  }
  useEffect(() => {
    if (covered || !held) {
      return
    }
    const timer = setTimeout(() => setHeld(false), SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [covered, held])
  return covered || held
}

/** Call it as a question is answered: touches then rest for a moment, so a double tap can't press
 *  what comes back in the sheet, or what lies under it once it has gone. */
export function useHoldTaps(): () => void {
  return useContext(HoldTapsContext)
}

/** Rests a bar's buttons for as long as a double tap takes. A finger that came down before then was meant for
 *  what they did before, however late it lifts. */
export function useTapRest() {
  const until = useRef(0)
  const rest = useCallback(() => {
    until.current = performance.now() + SECOND_TAP_MS
  }, [])
  const isResting = useCallback(() => pressLandedAt() < until.current, [])
  return { rest, isResting }
}

/** For what can take another's place, such as an approval, or change its words: whether this press, or key,
 *  began with what it `shows` up long enough to be read. */
export function useReadBeforePress(shows = '', ms = SECOND_TAP_MS): () => boolean {
  const shownAt = useRef(Infinity)
  useLayoutEffect(() => {
    shownAt.current = Infinity
    // The frame that draws it, which on a slow phone is late.
    const frame = requestAnimationFrame(() => (shownAt.current = performance.now()))
    return () => cancelAnimationFrame(frame)
  }, [shows])
  return useCallback(() => pressLandedAt() - shownAt.current >= ms, [ms])
}

/** For a message box that a question's card stands in for: whether it was back as this press began. Its Send
 *  comes back where the card's own was and looks the same, which a finger on its way there is slow to notice. */
export const useBoxWasBack = (hidden: boolean): (() => boolean) =>
  useReadBeforePress(String(hidden), 700)

/** For buttons that change what they do in place, such as Save into Overwrite: a tap right after a press, or
 *  right after `action` changed, was meant for what they did before. */
export function usePressOnce(action: string | undefined) {
  const { rest, isResting } = useTapRest()
  useLayoutEffect(() => rest, [action, rest])
  return (press: () => void) => () => {
    const ignored = isResting()
    // An ignored tap counts too, so a hand that keeps tapping presses nothing.
    rest()
    if (!ignored) {
      press()
    }
  }
}

/** A tap can beat a rising sheet to its place, or come down on its top row just as it shrinks: `covered`
 *  counts all it will take up, and for a moment all it did. */
export function useShrinkingSheet() {
  const last = useRef({ width: 0, height: 0, stood: 0, shrankAt: -Infinity })
  return useMemo(() => {
    const isRecent = () => performance.now() - last.current.shrankAt < SECOND_TAP_MS
    return {
      onSize: ({ width, height }: { width: number; height: number }) => {
        const { current } = last
        if (height < current.height) {
          // It eases down in many steps, all from the same place.
          current.stood = isRecent() ? Math.max(current.stood, current.height) : current.height
          current.shrankAt = performance.now()
        }
        current.width = width
        current.height = height
      },
      covered: ({ fromCenter, overFoot }: { fromCenter: number; overFoot: number }) =>
        Math.abs(fromCenter) <= last.current.width / 2 &&
        overFoot >= 0 &&
        overFoot <= (isRecent() ? last.current.stood : last.current.height)
    }
  }, [])
}

// The second tap lands a little off the first.
const SECOND_TAP_SLOP = 12

/** Lies over a menu where the button it grew from was, until a double tap is over: its second half would pick a row. */
export function SecondTapCover({
  button
}: {
  button: { x: number; y: number; width: number; height: number }
}) {
  const [up, setUp] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setUp(false), SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [])
  return up ? (
    <View
      // It draws nothing, so the app would leave it out and let the touch through.
      collapsable={false}
      style={{
        position: 'absolute',
        left: button.x - SECOND_TAP_SLOP,
        top: button.y - SECOND_TAP_SLOP,
        width: button.width + 2 * SECOND_TAP_SLOP,
        height: button.height + 2 * SECOND_TAP_SLOP
      }}
    />
  ) : null
}
