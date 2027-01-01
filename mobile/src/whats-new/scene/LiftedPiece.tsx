import type { ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import { STAGE_WIDTH } from '../announcement'
import { useEased } from './use-eased'

/** The one part of the screen a page is about, risen off the phone at a size that reads. */
export function LiftedPiece(props: {
  shown: boolean
  top: number
  width: number
  radius: number
  background: string
  moving: boolean
  children: ReactNode
}) {
  const { shown, width } = props
  const rise = useEased(shown ? 1 : 0, {
    moving: props.moving,
    ms: shown ? 620 : 260,
    delay: shown ? 380 : 0,
    from: 0
  })
  const style = useAnimatedStyle(
    () => ({
      opacity: Math.min(1, rise.get() * 2),
      transform: [{ translateY: (1 - rise.get()) * 16 }, { scale: 0.86 + 0.14 * rise.get() }]
    }),
    [rise]
  )
  return (
    <Animated.View
      pointerEvents={shown ? 'auto' : 'none'}
      style={[
        styles.piece,
        {
          top: props.top,
          left: (STAGE_WIDTH - width) / 2,
          width,
          borderRadius: props.radius,
          backgroundColor: props.background
        },
        style
      ]}
    >
      {props.children}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  piece: {
    position: 'absolute',
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    boxShadow: '0 28px 64px rgba(0, 0, 0, 0.55), 0 8px 20px rgba(0, 0, 0, 0.35)'
  }
})
