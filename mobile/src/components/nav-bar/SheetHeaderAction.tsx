import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { useStartTick } from '../../platform/haptics/start-tick'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ControlSwap, SwapFace } from '../motion/ControlSwap'

export type SheetTextAction = {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
}

/** One side's action, as its word. */
export function HeaderAction({ action, emphasis }: { action: SheetTextAction; emphasis: boolean }) {
  const notePress = useStartTick(action.busy === true)
  const colors = useMobileColors()
  const styles = useThemedStyles(sheetHeaderActionStylesSheet)
  return (
    <Pressable
      onPress={() => {
        notePress()
        action.onPress()
      }}
      disabled={action.disabled || action.busy}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: action.disabled === true, busy: action.busy === true }}
      // react-native-web maps aria-busy but not accessibilityState.busy.
      aria-busy={action.busy || undefined}
      style={({ pressed }) => [
        styles.action,
        pressed && styles.actionPressed,
        action.disabled && styles.actionDisabled
      ]}
    >
      <View style={styles.actionPad} />
      {/* Hidden, not gone: the header keeps its layout while the spinner stands over the word. */}
      <SwapFace shown={!action.busy} style={styles.actionFace}>
        <Text style={[styles.actionLabel, emphasis && styles.actionEmphasis]} numberOfLines={1}>
          {action.label}
        </Text>
      </SwapFace>
      <View pointerEvents="none" style={styles.actionSpinner}>
        <ControlSwap swapKey={action.busy ? 'busy' : 'idle'} icon>
          {action.busy ? <ActivityIndicator size="small" color={colors.textPrimary} /> : null}
        </ControlSwap>
      </View>
      <View style={styles.actionPad} />
    </Pressable>
  )
}

export const sheetHeaderActionStylesSheet = themedStyleSheet((colors) => ({
  // Give up the extra padding before truncating a long action.
  actionPad: { width: spacing.sm, flexShrink: 1 },
  action: {
    maxWidth: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radii.control,
    justifyContent: 'center'
  },
  // bgRaised is the light sheet's own color; the translucent fill reads on both themes.
  actionPressed: {
    backgroundColor: colors.translucentFill
  },
  actionDisabled: {
    opacity: feedback.disabledOpacity
  },
  actionFace: { maxWidth: '100%' },
  actionLabel: {
    ...type.navAction,
    flexShrink: 0,
    color: colors.textPrimary
  },
  actionEmphasis: {
    fontWeight: '600'
  },
  actionSpinner: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' }
}))
