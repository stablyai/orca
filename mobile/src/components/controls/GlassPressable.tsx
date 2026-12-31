import { useState, type Ref } from 'react'
import type { HostInstance, PressableProps, StyleProp, ViewStyle } from 'react-native'
import { MotionPressable } from '../motion/motion-pressable'

/** A Pressable whose press style may carry a `cssTransition`: the app eases those only on views Reanimated wraps, which take no style function. */
export function GlassPressable({
  style,
  disabled,
  onPressIn,
  onPressOut,
  ...props
}: Omit<PressableProps, 'style' | 'ref'> & {
  ref?: Ref<HostInstance>
  style: (pressed: boolean) => StyleProp<ViewStyle>
}) {
  const [held, setHeld] = useState(false)
  // Switched off under the finger, it hears no release.
  if (disabled && held) {
    setHeld(false)
  }
  return (
    <MotionPressable
      {...props}
      disabled={disabled}
      onPressIn={(event) => {
        setHeld(true)
        onPressIn?.(event)
      }}
      onPressOut={(event) => {
        setHeld(false)
        onPressOut?.(event)
      }}
      style={style(held)}
    />
  )
}
