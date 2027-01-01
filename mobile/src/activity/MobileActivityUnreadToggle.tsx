import { ListFilter, X } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { NavRailSlot, useNavRail } from '../layout/nav-rail'
import { useBottomBarSpace } from '../components/nav-bar/above-tab-bar'
import { glassSurface } from '../components/glass/glass-surface'
import { pressFeedbackStyle } from '../components/controls/press-feedback'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export const ACTIVITY_UNREAD_TOGGLE_HEIGHT = 48

/** Shows only what is unread or waiting; floats bottom-right over the list. */
export function MobileActivityUnreadToggle(props: {
  on: boolean
  onChange: (on: boolean) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const bottom = useBottomBarSpace() + spacing.lg
  if (useNavRail()) {
    return (
      <NavRailSlot slot="tools">
        <NavBarButton
          icon={ListFilter}
          accessibilityLabel={t('activity.filter.unread', 'Unread')}
          active={props.on}
          toggle
          onPress={() => props.onChange(!props.on)}
        />
      </NavRailSlot>
    )
  }
  return (
    <View style={[styles.anchor, { bottom }]} pointerEvents="box-none">
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: props.on }}
        // The page reads only the aria form.
        aria-checked={props.on}
        accessibilityLabel={t('activity.filter.unread', 'Unread')}
        hitSlop={6}
        onPress={() => props.onChange(!props.on)}
      >
        {({ pressed }) => (
          <Animated.View
            style={[
              styles.pill,
              props.on && styles.pillOn,
              pressFeedbackStyle('glass', pressed, {
                fill: colors.translucentFill,
                reduceMotion: reduceMotion !== false
              })
            ]}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.label, props.on && styles.labelOn]}
            >
              {t('activity.filter.unread', 'Unread')}
            </Text>
            {props.on ? <X size={16} color={colors.onAccent} strokeWidth={2.6} /> : null}
          </Animated.View>
        )}
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  anchor: { position: 'absolute', maxWidth: '90%', right: spacing.lg },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    height: ACTIVITY_UNREAD_TOGGLE_HEIGHT,
    borderRadius: radii.pill,
    ...glassSurface('control', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    })
  },
  pillOn: { backgroundColor: colors.accentBlue, borderColor: 'transparent' },
  label: { ...type.button, flexShrink: 1, color: colors.textPrimary },
  labelOn: { color: colors.onAccent }
}))
