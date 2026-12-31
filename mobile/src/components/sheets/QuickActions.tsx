import type { LucideIcon } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { pressFeedbackStyle } from '../controls/press-feedback'
import { MotionView } from '../motion/css-transition'
import type { ActionSheetAction } from './ActionSheetModal'

const IN_ROW = 4
/** Fewer than this read better as a list. */
const WORTH_A_ROW = 3
const CIRCLE = 66

type QuickAction = ActionSheetAction & { icon: LucideIcon }

/** An action whose icon and name say it all: nothing to read under it, no state to show, nothing to lose. */
const isQuick = (action: ActionSheetAction): action is QuickAction =>
  action.icon !== undefined &&
  !action.renderIcon &&
  !action.hint &&
  !action.status &&
  action.checked === undefined &&
  !action.navigates &&
  !action.destructive &&
  !action.disabled &&
  !action.loading &&
  action.group === undefined

/** The first few plain actions, for the round buttons an iOS share sheet starts with; the rest stay a list. */
export function splitQuickActions(actions: readonly ActionSheetAction[]): {
  quick: QuickAction[]
  listed: ActionSheetAction[]
} {
  // A question with a current answer is one list, never half buttons.
  const asks = actions.some((action) => action.checked !== undefined)
  const quick = asks ? [] : actions.filter(isQuick).slice(0, IN_ROW)
  if (quick.length < WORTH_A_ROW) {
    return { quick: [], listed: [...actions] }
  }
  return { quick, listed: actions.filter((action) => !quick.some((taken) => taken === action)) }
}

export function QuickActions({
  actions,
  onPress
}: {
  actions: readonly QuickAction[]
  onPress: (action: ActionSheetAction) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  return (
    <View style={styles.row}>
      {actions.map((action) => (
        <Pressable
          key={action.id ?? action.label}
          onPress={() => onPress(action)}
          accessibilityRole="button"
          accessibilityLabel={action.accessibilityLabel ?? action.label}
          style={styles.item}
        >
          {({ pressed }) => (
            <>
              <MotionView
                style={[
                  styles.circle,
                  pressFeedbackStyle('glass', pressed, {
                    fill: colors.translucentFill,
                    reduceMotion
                  })
                ]}
              >
                <action.icon size={28} color={colors.textPrimary} strokeWidth={1.8} />
              </MotionView>
              <Text style={styles.label} numberOfLines={2}>
                {action.label}
              </Text>
            </>
          )}
        </Pressable>
      ))}
    </View>
  )
}

// Measured on iOS 27's share sheet: 66 pt circles, four across, 12 pt names.
const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'flex-start',
    paddingTop: spacing.xs,
    paddingBottom: spacing.lg
  },
  item: { flex: 1, maxWidth: 96, alignItems: 'center', gap: spacing.sm, paddingHorizontal: 2 },
  circle: {
    width: CIRCLE,
    height: CIRCLE,
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.translucentFill
  },
  label: { fontSize: 12, lineHeight: 16, textAlign: 'center', color: colors.textPrimary }
}))
