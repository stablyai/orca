import { Plus } from 'lucide-react-native'
import { useEffect } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { glassSurface } from '../../components/glass/glass-surface'
import { NavRailSlot, useNavRail } from '../../layout/nav-rail'
import { NavBarButton, NavBarButtonGroup } from '../../components/nav-bar/NavBarButton'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_EASE_OUT } from './home-tabs'

const SIZE = 56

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
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const reducedMotion = useReduceMotion()
  const shown = useSharedValue(props.visible ? 1 : 0)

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

  const inRail = useNavRail()
  if (inRail) {
    return props.visible ? (
      <NavRailSlot slot="main">
        <NavBarButtonGroup rail main>
          <NavBarButton
            icon={Plus}
            accessibilityLabel={props.accessibilityLabel}
            onPress={props.onPress}
          />
        </NavBarButtonGroup>
      </NavRailSlot>
    ) : null
  }
  return (
    <View
      style={[styles.anchor, { bottom: props.bottom }]}
      pointerEvents={props.visible ? 'box-none' : 'none'}
      aria-hidden={!props.visible}
    >
      <Animated.View style={style}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.accessibilityLabel}
          tabIndex={props.visible ? 0 : -1}
          onPress={props.onPress}
          hitSlop={6}
        >
          {({ pressed }) => (
            <Animated.View
              style={[
                styles.button,
                pressFeedbackStyle('glass', pressed, {
                  fill: colors.translucentFill,
                  reduceMotion: reducedMotion
                })
              ]}
            >
              <Plus size={26} strokeWidth={2} color={colors.textPrimary} />
            </Animated.View>
          )}
        </Pressable>
      </Animated.View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  anchor: {
    position: 'absolute',
    right: 18
  },
  button: {
    width: SIZE,
    height: SIZE,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    // The page's + and every list's floating create share this fill.
    ...glassSurface('control', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    })
  }
}))
