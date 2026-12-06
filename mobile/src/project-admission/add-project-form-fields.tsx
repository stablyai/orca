import { use, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { triggerSelection } from '../platform/haptics/haptics'
import { ListRowSeparatorContext } from '../ui/components/ListRow'
import { CheckGlyph, ChevronRightGlyph } from '../ui/glyphs'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'

/** Paper's picker-style form field: a footnote label over a 44 fill control that pushes a picker.
 * Inset 16 like the TextField beside it, so values line up (the Sheet board draws 12). */
export function FormSelectField({
  label,
  value,
  checking = false,
  disabled = false,
  onPress
}: {
  label: string
  value: string | undefined
  /** The value is being checked: a spinner stands in for the chevron. */
  checking?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <View className="gap-2">
      <Text variant="footnote" tone={disabled ? 'faint' : 'muted'}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={value ? `${label}, ${value}` : label}
        accessibilityState={{ disabled, busy: checking || undefined }}
        disabled={disabled}
        onPress={onPress}
      >
        {({ pressed }) => (
          <MotionSurface
            className="h-11 flex-row items-center gap-3 rounded-md px-4"
            style={pressFillStyle(pressed && !disabled, colors.fillPressed, colors.fill)}
          >
            <Text
              tone={disabled ? 'faint' : 'foreground'}
              numberOfLines={1}
              className="min-w-0 flex-1"
            >
              {value ?? ''}
            </Text>
            {checking ? (
              <Spinner />
            ) : (
              <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
            )}
          </MotionSurface>
        )}
      </Pressable>
    </View>
  )
}

/** The form's one result line under its last field: where it lands, or what to fix (in danger). */
export function FormNote({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return (
    <Text
      variant="footnote"
      tone={error ? 'danger' : 'muted'}
      accessibilityRole={error ? 'alert' : undefined}
      // Android announces newly shown text only through a live region.
      accessibilityLiveRegion={error ? 'polite' : undefined}
    >
      {children}
    </Text>
  )
}

/** ListRow's one-line choice row, as a radio: the current computer carries the brand check, and
 * picking another one ticks. ListRow can't take the radio role. */
export function HostChoiceRow({
  title,
  selected,
  onPress
}: {
  title: string
  selected: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={title}
      accessibilityState={{ checked: selected, selected }}
      onPress={() => {
        if (!selected) {
          triggerSelection()
        }
        onPress()
      }}
    >
      {({ pressed }) => (
        <MotionSurface
          className="min-h-11 flex-row items-center gap-3 px-4 py-3"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Text numberOfLines={1} className="min-w-0 flex-1">
            {title}
          </Text>
          {selected ? <Icon icon={CheckGlyph} size={20} color={colors.brandText} /> : null}
          {separator ? (
            <View
              pointerEvents="none"
              className="absolute right-0 bottom-0 left-4 bg-separator"
              style={{ height: StyleSheet.hairlineWidth }}
            />
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}
