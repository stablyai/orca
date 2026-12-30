import { useEffect, useState, type ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'

const SECOND_TAP_MS = 400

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
