import { useRef } from 'react'
import type { TextInputInstance } from 'react-native'
import { useTextInputContentHeight } from '../../../platform/text-input/text-input-content-height'
import { TextInput } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

/**
 * Paper's form-sheet multiline field (fill, radius md, 88 tall, 11 above and below, 12 in) without
 * a label: the sheet's title already names what it holds, and the placeholder asks for it.
 */
export function ReviewNoteField({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel
}: {
  value: string
  onChangeText: (text: string) => void
  placeholder: string
  accessibilityLabel: string
}) {
  const colors = useUiColors()
  const ref = useRef<TextInputInstance | null>(null)
  // Native multiline inputs size themselves; the page has to measure its textarea.
  const webHeight = useTextInputContentHeight(ref, value)
  return (
    <TextInput
      ref={ref}
      value={value}
      onChangeText={onChangeText}
      autoFocus
      multiline
      textAlignVertical="top"
      placeholder={placeholder}
      placeholderTextColor={colors.faintForeground}
      selectionColor={colors.brand}
      cursorColor={colors.brand}
      accessibilityLabel={accessibilityLabel}
      className="min-h-22 rounded-md bg-fill px-3 py-[11px] text-body text-foreground outline-0"
      style={webHeight !== undefined ? { height: webHeight } : undefined}
    />
  )
}
