import { useRef, useState, type Ref } from 'react'
import type { TextInputInstance, TextInputProps } from 'react-native'
import { useTextInputContentHeight } from '../../platform/text-input/text-input-content-height'
import { ClearGlyph } from '../glyphs'
import { Icon } from '../icon'
import { cn, Pressable, TextInput, View } from '../primitives'
import { useUiColors } from '../theme/use-ui-colors'
import { FocusArea } from './SearchField'
import { Text } from './Text'

// Paper Components › TextField (UITextField, shadcn Field anatomy, M3 filled field). Label above,
// a 44 fill control, helper or error under it. Focus swaps in a 2 pt brand ring and error a 1 pt
// danger edge; the inset shrinks by the edge so the text never moves.

type InputPassthrough = Pick<
  TextInputProps,
  | 'autoCapitalize'
  | 'autoComplete'
  | 'autoCorrect'
  | 'autoFocus'
  | 'keyboardType'
  | 'maxLength'
  | 'onSubmitEditing'
  | 'returnKeyType'
  | 'secureTextEntry'
  | 'submitBehavior'
  | 'textContentType'
>

export type TextFieldProps = InputPassthrough & {
  label: string
  value: string
  onChangeText: (text: string) => void
  placeholder?: string
  helper?: string
  // Says what to do next; replaces the helper. Validate on leaving the field, not per keystroke.
  error?: string
  // Dimmed, not removed; prefer read-only text.
  disabled?: boolean
  // Shows a trailing clear ✕ while there's a value.
  clearAccessibilityLabel?: string
  // Code-like values (commands, URLs, keys) in the mono face; the size stays 17 so iOS never zooms the page.
  mono?: boolean
  onFocus?: TextInputProps['onFocus']
  onBlur?: TextInputProps['onBlur']
  inputRef?: Ref<TextInputInstance>
  testID?: string
  className?: string
}

type Edge = 'none' | 'focused' | 'error'

// The 2 pt ring and 1 pt edge replace 2 and 1 of the 16 inset.
const CONTROL_CLASS: Record<Edge, string> = {
  none: 'px-4',
  focused: 'border-2 border-brand-ring px-3.5',
  error: 'border border-danger px-[15px]'
}
const AREA_CLASS: Record<Edge, string> = {
  none: 'px-4 py-3',
  focused: 'border-2 border-brand-ring px-3.5 py-2.5',
  error: 'border border-danger px-[15px] py-[11px]'
}
const CONTROL_WITH_CLEAR_CLASS: Record<Edge, string> = {
  none: 'pl-4 pr-1',
  focused: 'border-2 border-brand-ring pl-3.5 pr-0.5',
  error: 'border border-danger pl-[15px] pr-[3px]'
}

// The 36 clear box grows to a 44 touch box.
const CLEAR_HIT_SLOP = 4

export function TextField(props: TextFieldProps) {
  return <Field {...props} multiline={false} />
}

// Multiline: opens three lines tall (12 + 3 × 22 + 12 = 90) and grows with its text.
export function TextArea(props: Omit<TextFieldProps, 'clearAccessibilityLabel'>) {
  return <Field {...props} multiline />
}

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  helper,
  error,
  disabled = false,
  clearAccessibilityLabel,
  mono = false,
  onFocus,
  onBlur,
  inputRef,
  testID,
  className,
  multiline,
  ...inputProps
}: TextFieldProps & { multiline: boolean }) {
  const colors = useUiColors()
  const ownRef = useRef<TextInputInstance | null>(null)
  const [focused, setFocused] = useState(false)
  // Native multiline inputs size themselves; the page has to measure its textarea.
  const webHeight = useTextInputContentHeight(ownRef, value)
  const edge: Edge = focused ? 'focused' : error !== undefined ? 'error' : 'none'
  const showClear =
    !multiline && !disabled && clearAccessibilityLabel !== undefined && value.length > 0
  const bindRef = (node: TextInputInstance | null) => {
    ownRef.current = node
    if (typeof inputRef === 'function') {
      inputRef(node)
    } else if (inputRef) {
      inputRef.current = node
    }
  }
  const message = error ?? helper
  return (
    <View className={cn('gap-2', className)}>
      <Text variant="footnote" tone={disabled ? 'faint' : 'muted'}>
        {label}
      </Text>
      <View
        className={cn(
          'rounded-md bg-fill',
          multiline
            ? cn('min-h-[90px]', AREA_CLASS[edge])
            : cn(
                'h-11 shrink-0 flex-row items-center',
                showClear ? cn('gap-2', CONTROL_WITH_CLEAR_CLASS[edge]) : CONTROL_CLASS[edge]
              )
        )}
      >
        {disabled ? null : <FocusArea onPress={() => ownRef.current?.focus()} />}
        <TextInput
          ref={bindRef}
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
          onFocus={(event) => {
            setFocused(true)
            onFocus?.(event)
          }}
          onBlur={(event) => {
            setFocused(false)
            onBlur?.(event)
          }}
          clearButtonMode="never"
          accessibilityLabel={label}
          accessibilityHint={message}
          accessibilityState={{ disabled }}
          aria-invalid={error !== undefined}
          testID={testID}
          style={multiline && webHeight !== undefined ? { height: webHeight } : undefined}
          className={cn(
            'min-w-0 p-0 text-body outline-0',
            mono && 'font-mono',
            !multiline && 'flex-1 basis-0 text-ellipsis',
            disabled ? 'text-faint-foreground' : 'text-foreground'
          )}
          {...inputProps}
        />
        {showClear ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={clearAccessibilityLabel}
            onPress={() => {
              onChangeText('')
              requestAnimationFrame(() => ownRef.current?.focus())
            }}
            hitSlop={CLEAR_HIT_SLOP}
            className="size-9 shrink-0 items-center justify-center"
          >
            <Icon icon={ClearGlyph} size={20} color={colors.faintForeground} />
          </Pressable>
        ) : null}
      </View>
      {message !== undefined ? (
        <Text variant="footnote" tone={error !== undefined ? 'danger' : 'muted'}>
          {message}
        </Text>
      ) : null}
    </View>
  )
}
