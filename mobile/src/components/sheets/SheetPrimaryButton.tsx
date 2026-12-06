import type { LucideIcon } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { themedStyleSheet } from '../../theme/themed-styles'
import { Button } from '../../ui/components/Button'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { PRESS_OPACITY } from '../../ui/motion'
import { pressScaleStyle } from '../../ui/press'
import { ActivityIndicator, cn, MotionSurface, Pressable } from '../../ui/primitives'
import { textStyles } from '../../ui/theme/tokens'
import { uiColorsForScheme, useUiColors } from '../../ui/theme/use-ui-colors'

type SheetPrimaryButtonProps = {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  testID?: string
  /** Merge keeps desktop's merge green for the one action that lands a pull request. */
  tone?: 'default' | 'merge'
  size?: 'default' | 'compact'
  icon?: LucideIcon
  accessibilityLabel?: string
  accessibilityHint?: string
}

/** A sheet's full-width commit at its foot, e.g. "Create worktree": Paper's primary Button, lg (compact: sm). */
export function SheetPrimaryButton({
  label,
  onPress,
  disabled = false,
  busy = false,
  testID,
  tone = 'default',
  size = 'default',
  icon,
  accessibilityLabel,
  accessibilityHint
}: SheetPrimaryButtonProps) {
  if (tone === 'merge') {
    return (
      <MergeButton
        label={label}
        onPress={onPress}
        disabled={disabled}
        busy={busy}
        testID={testID}
        compact={size === 'compact'}
        icon={icon}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
      />
    )
  }
  return (
    <Button
      label={label}
      onPress={onPress}
      variant="primary"
      size={size === 'compact' ? 'sm' : 'lg'}
      icon={icon}
      disabled={disabled}
      loading={busy}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
    />
  )
}

// Paper has no merge tone: the primary capsule's anatomy on the success fill (the domain's merge green).
function MergeButton({
  label,
  onPress,
  disabled,
  busy,
  testID,
  compact,
  icon,
  accessibilityLabel,
  accessibilityHint
}: {
  label: string
  onPress: () => void
  disabled: boolean
  busy: boolean
  testID: string | undefined
  compact: boolean
  icon: LucideIcon | undefined
  accessibilityLabel: string | undefined
  accessibilityHint: string | undefined
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const ink = disabled ? colors.faintForeground : colors.brandForeground
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      hitSlop={compact ? { top: 6, bottom: 6, left: 0, right: 0 } : undefined}
      testID={testID}
      className={compact ? undefined : 'self-stretch'}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(
            'flex-row items-center justify-center gap-2 rounded-full',
            compact ? 'h-8 px-3' : 'h-13 self-stretch px-4',
            disabled ? 'bg-fill' : 'bg-success'
          )}
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {busy ? (
            <ActivityIndicator size="small" color={ink} />
          ) : icon ? (
            <Icon icon={icon} size={20} color={ink} />
          ) : null}
          <Text
            variant={compact ? 'subhead' : 'body'}
            weight="semibold"
            tone={disabled ? 'faint' : 'onBrand'}
            numberOfLines={1}
          >
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Paper's primary Button as a style sheet, for the few bars that still draw a MobilePendingButton.
export const sheetPrimaryButtonStylesSheet = themedStyleSheet((_palette, scheme) => {
  const colors = uiColorsForScheme(scheme)
  return {
    button: {
      height: 52,
      borderRadius: 9999,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      gap: 8,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 16
    },
    compact: { height: 32, paddingHorizontal: 12 },
    compactLabel: { ...textStyles.subhead, fontWeight: '600' },
    merge: { backgroundColor: colors.success },
    pressed: { opacity: PRESS_OPACITY },
    label: { ...textStyles.body, fontWeight: '600', color: colors.primaryForeground }
  }
})
