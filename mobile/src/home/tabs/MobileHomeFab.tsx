import { Plus } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { HOME_EASE_OUT } from './home-tabs'

/**
 * The tab's one creating action, floating bottom-right above the tab bar.
 * It scales in from 0.9 when a tab gains it and fades out when one loses it.
 */
export function MobileHomeFab(props: {
  visible: boolean
  accessibilityLabel: string
  bottom: number
  onPress: () => void
}) {
  const colors = useUiColors()
  const reducedMotion = useReduceMotion()
  const shown = useSharedValue(props.visible ? 1 : 0)
  const [pressed, setPressed] = useState(false)

  // Stays mounted while hidden, so a quick flip back to the tab reverses the fade mid-way.
  useEffect(() => {
    shown.value = withTiming(props.visible ? 1 : 0, {
      duration: reducedMotion ? 0 : props.visible ? 220 : 140,
      easing: HOME_EASE_OUT
    })
  }, [props.visible, reducedMotion, shown])

  const style = useAnimatedStyle(
    () => ({
      opacity: shown.value,
      transform: [{ scale: reducedMotion ? 1 : 0.9 + shown.value * 0.1 }]
    }),
    [shown, reducedMotion]
  )

  return (
    <View
      className="absolute right-4"
      style={{ bottom: props.bottom }}
      pointerEvents={props.visible ? 'box-none' : 'none'}
    >
      <Animated.View style={style}>
        <Pressable
          accessibilityRole="button"
          accessibilityElementsHidden={!props.visible}
          importantForAccessibility={props.visible ? 'auto' : 'no-hide-descendants'}
          accessibilityLabel={props.accessibilityLabel}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          onPress={props.onPress}
          hitSlop={6}
        >
          {/* Paper says nothing on a floating button: the primary fill, a 24 icon, menu elevation. */}
          <MotionSurface
            className="size-14 items-center justify-center rounded-full bg-primary shadow-menu"
            style={pressScaleStyle(pressed, reducedMotion)}
          >
            <Icon icon={Plus} size={24} color={colors.primaryForeground} />
          </MotionSurface>
        </Pressable>
      </Animated.View>
    </View>
  )
}
