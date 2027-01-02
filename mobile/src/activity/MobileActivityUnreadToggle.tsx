import { ListFilter, X } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { NavRailSlot, useNavRail } from '../layout/nav-rail'
import { pressFeedbackStyle } from '../components/controls/press-feedback'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export const ACTIVITY_UNREAD_TOGGLE_HEIGHT = 38

/** Shows only what is unread or waiting; floats bottom-right over the list. */
export function MobileActivityUnreadToggle(props: {
  on: boolean
  onChange: (on: boolean) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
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
    <View style={styles.anchor} pointerEvents="box-none">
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
              pressFeedbackStyle('surface', pressed, {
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

const stylesSheet = themedStyleSheet((colors) => ({
  anchor: { position: 'absolute', maxWidth: '90%', right: spacing.lg, bottom: spacing.lg },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    height: ACTIVITY_UNREAD_TOGGLE_HEIGHT,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 10,
    elevation: 4
  },
  pillOn: { backgroundColor: colors.accentBlue },
  label: { ...type.buttonCompact, flexShrink: 1, color: colors.bgBase },
  labelOn: { color: colors.onAccent }
}))
