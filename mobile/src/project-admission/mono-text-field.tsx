// Paper's TextField / TextArea, drawn as the ui one draws them, with its text in the code face: for
// a URL, a command or a pasted config, where every character counts. The ui field has no mono option.
import { useRef, useState } from 'react'
import type { TextInputInstance, TextInputProps } from 'react-native'
import { useTextInputContentHeight } from '../platform/text-input/text-input-content-height'
import { FocusArea } from '../ui/components/SearchField'
import { Text } from '../ui/components/Text'
import { cn, TextInput, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'

type Edge = 'none' | 'focused' | 'invalid'

// The 2 pt ring and 1 pt edge replace 2 and 1 of the 16 inset, so the text never moves.
const CONTROL_CLASS: Record<Edge, string> = {
  none: 'px-4',
  focused: 'border-2 border-brand-ring px-3.5',
  invalid: 'border border-danger px-[15px]'
}
const AREA_CLASS: Record<Edge, string> = {
  none: 'px-4 py-3',
  focused: 'border-2 border-brand-ring px-3.5 py-2.5',
  invalid: 'border border-danger px-[15px] py-[11px]'
}

export function MonoTextField({
  label,
  value,
  onChangeText,
  placeholder,
  helper,
  error,
  disabled = false,
  multiline = false,
  ...inputProps
}: Pick<
  TextInputProps,
  | 'autoCapitalize'
  | 'autoCorrect'
  | 'autoFocus'
  | 'keyboardType'
  | 'maxLength'
  | 'onSubmitEditing'
  | 'returnKeyType'
> & {
  label: string
  value: string
  onChangeText: (text: string) => void
  placeholder?: string
  helper?: string
  error?: string
  disabled?: boolean
  multiline?: boolean
}) {
  const colors = useUiColors()
  const ref = useRef<TextInputInstance | null>(null)
  const [focused, setFocused] = useState(false)
  // Native multiline inputs size themselves; the page has to measure its textarea.
  const webHeight = useTextInputContentHeight(ref, value)
  const edge: Edge = focused ? 'focused' : error !== undefined ? 'invalid' : 'none'
  const message = error ?? helper
  return (
    <View className="gap-2">
      <Text variant="footnote" tone={disabled ? 'faint' : 'muted'}>
        {label}
      </Text>
      <View
        className={cn(
          'rounded-md bg-fill',
          multiline
            ? cn('min-h-[90px]', AREA_CLASS[edge])
            : cn('h-11 shrink-0 flex-row items-center', CONTROL_CLASS[edge])
        )}
      >
        {disabled ? null : <FocusArea onPress={() => ref.current?.focus()} />}
        <TextInput
          ref={ref}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.faintForeground}
          selectionColor={colors.brand}
          cursorColor={colors.brand}
          editable={!disabled}
          multiline={multiline}
          scrollEnabled={!multiline}
          textAlignVertical={multiline ? 'top' : 'center'}
          numberOfLines={multiline ? undefined : 1}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          clearButtonMode="never"
          accessibilityLabel={label}
          accessibilityHint={message}
          accessibilityState={{ disabled }}
          aria-invalid={error !== undefined}
          style={multiline && webHeight !== undefined ? { height: webHeight } : undefined}
          className={cn(
            'min-w-0 p-0 font-mono text-body outline-0',
            !multiline && 'flex-1 basis-0 text-ellipsis',
            disabled ? 'text-faint-foreground' : 'text-foreground'
          )}
          {...inputProps}
        />
      </View>
      {message !== undefined ? (
        <Text variant="footnote" tone={error !== undefined ? 'danger' : 'muted'}>
          {message}
        </Text>
      ) : null}
    </View>
  )
}
