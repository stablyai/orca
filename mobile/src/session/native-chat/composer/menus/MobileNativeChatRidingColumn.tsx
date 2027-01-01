import { useRef, type ReactNode, type RefObject } from 'react'
import { StyleSheet, View, type HostInstance, type StyleProp, type ViewStyle } from 'react-native'
import { useKeyboardRide } from '../../../../components/motion/keyboard-ride'
import { MobileNativeChatComposerMenuHost } from './MobileNativeChatComposerMenuHost'

const NOTHING_RIDES: RefObject<HostInstance | null> = { current: null }

/** A transcript (its first child) over its composer, which ride the keyboard together. */
export function MobileNativeChatRidingColumn({
  columnRef,
  keyboardLift,
  floor = 0,
  below,
  isFollowing,
  style,
  testID,
  children
}: {
  /** For a caller that asks whose keyboard it is. */
  columnRef?: RefObject<HostInstance | null>
  /** How far the keyboard reaches over `floor`; left out in a sheet, which keeps itself over it. */
  keyboardLift?: number
  /** Room under the composer with no keyboard. */
  floor?: number
  /** What the caller already keeps clear under the column. */
  below?: number
  /** Whether the transcript is held at its end; without it, whether it is scrolled there. */
  isFollowing?: () => boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  children: ReactNode
}): React.JSX.Element {
  const ownRef = useRef<HostInstance>(null)
  const ref = columnRef ?? ownRef
  const rides = keyboardLift !== undefined
  const ride = useKeyboardRide(rides ? ref : NOTHING_RIDES, {
    pad: floor + (keyboardLift ?? 0),
    floor,
    below,
    isFollowing
  })
  return (
    <View style={styles.clip}>
      <MobileNativeChatComposerMenuHost
        hostRef={ref}
        testID={testID}
        style={[styles.column, style, rides && ride]}
      >
        {children}
      </MobileNativeChatComposerMenuHost>
    </View>
  )
}

const styles = StyleSheet.create({
  clip: { flex: 1, overflow: 'hidden' },
  column: { flex: 1 }
})
