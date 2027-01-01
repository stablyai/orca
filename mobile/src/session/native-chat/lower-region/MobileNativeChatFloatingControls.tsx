import { useEffect, useRef } from 'react'
import { Animated, Easing, Platform, Pressable, View } from 'react-native'
import { ArrowDown } from 'lucide-react-native'
import { SHEET_CURVE } from '../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { feedback } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { stylesSheet } from '../mobile-native-chat-view-styles'
import { GLASS_ON } from '../../../components/glass/glass-surface'
import { NavBarButton } from '../../../components/nav-bar/NavBarButton'
import { NavRailButton } from '../../../components/nav-bar/NavRailButton'
import { useNavRail, useNavRailRoomOverKeyboard } from '../../../layout/nav-rail'
import { useIsStepping } from '../../../navigation/open-beside'
import { MobileEdgeFade } from '../../../components/list/MobileEdgeFade'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'

const JUMP_EASING = Easing.bezier(...SHEET_CURVE)

/** What floats over the transcript: its edge fades and the jump to the latest message. */
export function MobileNativeChatFloatingControls({
  showJumpToTail,
  onJumpToTail,
  canvasFades = false,
  staysOver = false
}: {
  showJumpToTail: boolean
  onJumpToTail: () => void
  /** A chat on the chat canvas; bot screens on other grounds draw none. */
  canvasFades?: boolean
  /** Keeps the jump here where a side strip would take it: a terminal's keys fill that. */
  staysOver?: boolean
}): React.JSX.Element {
  const overKeyboard = useNavRailRoomOverKeyboard() !== null
  // Feed's steps need its place in the strip, so it floats over the chat.
  const stepping = useIsStepping()
  const inRail = useNavRail() && !staysOver && !overKeyboard && !stepping
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const reducedMotion = useReduceMotion()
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
  const scale = reducedMotion ? 1 : shown.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] })
  const jumpLabel = t('session.nativeChatFloatingControls.scrollToLatest', 'Scroll to latest')
  return (
    <>
      {/* Rows fade into the canvas under the tabs and above the composer, not at a hard edge; glass lets them run on under both. */}
      {canvasFades && !GLASS_ON ? (
        <>
          <MobileEdgeFade edge="top" color={colors.chatCanvas} />
          <MobileEdgeFade edge="bottom" color={colors.chatCanvas} />
        </>
      ) : null}
      {inRail && showJumpToTail ? (
        <NavRailButton slot="latest">
          <NavBarButton icon={ArrowDown} accessibilityLabel={jumpLabel} onPress={onJumpToTail} />
        </NavRailButton>
      ) : null}
      <View
        pointerEvents="box-none"
        style={[styles.floatingControls, inRail && styles.floatingControlsInRail]}
      >
        <Animated.View
          pointerEvents={showJumpToTail ? 'box-none' : 'none'}
          aria-hidden={!showJumpToTail}
          style={{ opacity: shown, transform: [{ scale }] }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={showJumpToTail ? jumpLabel : undefined}
            focusable={showJumpToTail}
            style={({ pressed }) => [styles.fab, pressed && { opacity: feedback.pressedOpacity }]}
            // A 44 pt target around the 38 pt button.
            hitSlop={3}
            onPress={onJumpToTail}
          >
            <ArrowDown size={18} color={colors.textPrimary} strokeWidth={2.2} />
          </Pressable>
        </Animated.View>
      </View>
    </>
  )
}
