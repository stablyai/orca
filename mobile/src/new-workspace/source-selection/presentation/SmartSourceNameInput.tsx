import { useRef, useState, type Ref } from 'react'
import type { TextInputInstance, TextInputProps } from 'react-native'
import { FocusArea } from '../../../ui/components/SearchField'
import { cn, TextInput, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

// Paper TextField's control without its label (the sheet or field above names it): a 44 fill field,
// a 2 pt brand ring while focused. The ring replaces 2 of the 16 inset so the text never moves.
export function SmartSourceNameInput({
  inputRef,
  disabled = false,
  onFocus,
  onBlur,
  ...inputProps
}: Omit<
  TextInputProps,
  'style' | 'placeholderTextColor' | 'selectionColor' | 'cursorColor' | 'editable'
> & {
  inputRef?: Ref<TextInputInstance>
  // Dimmed: the value and placeholder turn faint.
  disabled?: boolean
  // False keeps the input undimmed but unfocusable, e.g. while its sheet is mid-swap.
  editable?: boolean
}) {
  const colors = useUiColors()
  const ownRef = useRef<TextInputInstance | null>(null)
  const [focused, setFocused] = useState(false)
  const editable = !disabled && inputProps.editable !== false
  const bindRef = (node: TextInputInstance | null) => {
    ownRef.current = node
    if (typeof inputRef === 'function') {
      inputRef(node)
    } else if (inputRef) {
      inputRef.current = node
    }
  }
  return (
    <View
      className={cn(
        'h-11 shrink-0 flex-row items-center rounded-md bg-fill',
        focused ? 'border-2 border-brand-ring px-3.5' : 'px-4'
      )}
    >
      {editable ? <FocusArea onPress={() => ownRef.current?.focus()} /> : null}
      <TextInput
        ref={bindRef}
        placeholderTextColor={colors.faintForeground}
        selectionColor={colors.brand}
        cursorColor={colors.brand}
        numberOfLines={1}
        onFocus={(event) => {
          setFocused(true)
          onFocus?.(event)
        }}
        onBlur={(event) => {
          setFocused(false)
          onBlur?.(event)
        }}
        className={cn(
          'min-w-0 flex-1 basis-0 p-0 text-body outline-0',
          disabled ? 'text-faint-foreground' : 'text-foreground'
        )}
        {...inputProps}
        editable={editable}
      />
    </View>
  )
}
