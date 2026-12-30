import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'

export const SECOND_TAP_MS = 400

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

export const HoldTapsContext = createContext<() => void>(() => {})

/** Call it as a question is answered: its sheet then ignores touches for a moment, so a double tap
 *  can't pick from the menu or list that comes back in its place. */
export function useHoldTaps(): () => void {
  return useContext(HoldTapsContext)
}

/** The sheet's side of `useHoldTaps`. */
export function useTapHold(): [held: boolean, hold: () => void] {
  const [held, setHeld] = useState<object | null>(null)
  useEffect(() => {
    if (held === null) {
      return
    }
    const timer = setTimeout(() => setHeld(null), SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [held])
  const hold = useCallback(() => setHeld({}), [])
  return [held !== null, hold]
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
    <View style={style} pointerEvents={risen ? 'auto' : 'none'}>
      {children}
    </View>
  )
}
