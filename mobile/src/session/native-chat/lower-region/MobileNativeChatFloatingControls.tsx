import { useEffect, useRef } from 'react'
import { Animated, Easing, Platform } from 'react-native'
import { ArrowDown } from 'lucide-react-native'
import { SHEET_CURVE } from '../../../components/motion/sheet-motion-values'
import { MobileEdgeFade } from '../../../components/list/MobileEdgeFade'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { Icon } from '../../../ui/icon'
import { MotionSurface, Pressable, View } from '../../../ui/primitives'
import { pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

const JUMP_EASING = Easing.bezier(...SHEET_CURVE)

/** What floats over the transcript: its edge fades and the jump to the latest message. */
export function MobileNativeChatFloatingControls({
  showJumpToTail,
  onJumpToTail,
  canvasFades = false
}: {
  showJumpToTail: boolean
  onJumpToTail: () => void
  /** A chat on the chat canvas; bot screens on other grounds draw none. */
  canvasFades?: boolean
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const shown = useRef(new Animated.Value(showJumpToTail ? 1 : 0)).current
  // Stays mounted so a scroll that flips it mid-fade turns the fade around instead of popping.
  useEffect(() => {
    const animation = Animated.timing(shown, {
      toValue: showJumpToTail ? 1 : 0,
      duration: showJumpToTail ? 160 : 120,
      easing: JUMP_EASING,
      useNativeDriver: Platform.OS !== 'web'
    })
    animation.start()
    return () => animation.stop()
  }, [showJumpToTail, shown])
  const scale = reduceMotion ? 1 : shown.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] })
  return (
    <>
      {/* Rows fade into the canvas under the tabs and above the composer, not at a hard edge. */}
      {canvasFades ? <MobileEdgeFade edge="top" color={colors.background} /> : null}
      {canvasFades ? <MobileEdgeFade edge="bottom" color={colors.background} /> : null}
      <View
        pointerEvents="box-none"
        className="absolute right-3 bottom-3 flex-row items-center gap-2"
      >
        <Animated.View
          pointerEvents={showJumpToTail ? 'box-none' : 'none'}
          accessibilityElementsHidden={!showJumpToTail}
          importantForAccessibility={showJumpToTail ? 'auto' : 'no-hide-descendants'}
          style={{ opacity: shown, transform: [{ scale }] }}
        >
          <Pressable
            accessibilityLabel={
              showJumpToTail
                ? t('session.nativeChatFloatingControls.scrollToLatest', 'Scroll to latest')
                : undefined
            }
            disabled={!showJumpToTail}
            focusable={showJumpToTail}
            onPress={onJumpToTail}
          >
            {({ pressed }) => (
              // A 44 button floating over the transcript: Paper's popover surface and menu elevation.
              <MotionSurface
                className="size-11 items-center justify-center rounded-full bg-popover shadow-menu"
                style={pressScaleStyle(pressed, reduceMotion)}
              >
                <Icon icon={ArrowDown} size={24} color={colors.foreground} />
              </MotionSurface>
            )}
          </Pressable>
        </Animated.View>
      </View>
    </>
  )
}
