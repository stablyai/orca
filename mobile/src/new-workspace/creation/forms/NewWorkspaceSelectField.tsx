import type { ReactNode } from 'react'
import { ChevronRightGlyph } from '../../../ui/glyphs'
import { Icon } from '../../../ui/icon'
import { MotionSurface, Pressable, View } from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { Text } from '../../../ui/components/Text'

// Paper Components › Sheet: the form's picker-style control. A 44 fill field with a 20 leading
// mark, the value in body, and a faint 20 chevron when it opens a picker.
export function NewWorkspaceSelectField({
  value,
  placeholder = false,
  leading,
  trailing,
  disabled = false,
  onPress,
  accessibilityLabel,
  expanded
}: {
  value: string
  // The value is a prompt ("Select a project"), drawn faint.
  placeholder?: boolean
  leading?: ReactNode
  // Replaces the chevron, e.g. a disclosure that turns.
  trailing?: ReactNode
  disabled?: boolean
  // Absent: the field shows a fixed value and opens nothing.
  onPress?: () => void
  accessibilityLabel: string
  expanded?: boolean
}) {
  const colors = useUiColors()
  const interactive = onPress !== undefined && !disabled
  const body = (pressed: boolean) => (
    <MotionSurface
      className="h-11 flex-row items-center gap-3 rounded-md px-3"
      style={pressFillStyle(pressed && interactive, colors.fillPressed, colors.fill)}
    >
      {leading ? <View className="size-5 items-center justify-center">{leading}</View> : null}
      <Text
        numberOfLines={1}
        tone={disabled || placeholder ? 'faint' : 'foreground'}
        className="min-w-0 flex-1 basis-0"
      >
        {value}
      </Text>
      {trailing ??
        (onPress ? (
          <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
        ) : null)}
    </MotionSurface>
  )
  if (onPress === undefined) {
    return (
      <View accessible accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled }}>
        {body(false)}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, ...(expanded !== undefined ? { expanded } : {}) }}
      disabled={disabled}
      onPress={onPress}
    >
      {({ pressed }) => body(pressed)}
    </Pressable>
  )
}
