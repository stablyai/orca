import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { CONTENT_RESIZE_MS, SECOND_TAP_MS } from '../motion/sheet-motion-values'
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

/** A sheet that shrinks as a finger comes down on its top row leaves the tap outside it. For a moment
 *  `covered` still counts everything up to where it stood. */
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
        isRecent() &&
        Math.abs(fromCenter) <= last.current.width / 2 &&
        overFoot >= 0 &&
        overFoot <= last.current.stood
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

/** For a list whose tapped row folds away: `hold` rests its touches until the rows below have landed
 *  under the finger and a double tap is over, so its second half can't hit the next row. */
export function useHoldFoldingRows(): [held: boolean, hold: () => void] {
  const [held, setHeld] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const hold = useCallback(() => {
    clearTimeout(timer.current)
    setHeld(true)
    timer.current = setTimeout(() => setHeld(false), CONTENT_RESIZE_MS + SECOND_TAP_MS)
  }, [])
  return [held, hold]
}

/** Ignores touches until its sheet has risen, so a double tap can't pick a row passing under the finger. */
export function RisenSheetRows({
  style,
  children
}: {
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const [risen, setRisen] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setRisen(true), SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <View style={style} pointerEvents={risen ? undefined : 'none'}>
      {children}
    </View>
  )
}
