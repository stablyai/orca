import { ActivityIndicator, cn, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

/**
 * The pending rule for a composer IconButton: the control that started the request keeps its size
 * and fill, its icon swapped for a spinner, and takes no presses until it settles.
 */
export function MobileNativeChatPendingDisc({
  label,
  variant
}: {
  label: string
  variant: 'filled' | 'tonal' | 'plain'
}): React.JSX.Element {
  const colors = useUiColors()
  return (
    <View
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: true, busy: true }}
      aria-busy
      className={cn(
        'size-11 items-center justify-center rounded-full',
        variant === 'filled' ? 'bg-primary' : variant === 'tonal' && 'bg-fill'
      )}
    >
      <ActivityIndicator
        size="small"
        color={variant === 'filled' ? colors.primaryForeground : colors.foreground}
      />
    </View>
  )
}
