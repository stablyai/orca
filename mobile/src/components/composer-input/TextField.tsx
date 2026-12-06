import { useCallback, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  TextInput,
  View,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type ViewStyle
} from 'react-native'
import { Text } from '../../ui/components/Text'
import { FocusArea } from '../../ui/components/SearchField'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { composerInputStylesSheet as stylesSheet } from './composer-input-styles'
import { useThemedStyles } from '../../theme/themed-styles'

type TextFieldProps = Omit<TextInputProps, 'style' | 'placeholderTextColor' | 'selectionColor'> & {
  inputRef?: Ref<TextInputInstance>
  /** An icon before the text, e.g. Search. */
  leading?: ReactNode
  /** A control after the text, e.g. a clear chip. */
  trailing?: ReactNode
  /** A label before the text, where a ListRow's title sits, for a field among other rows. */
  label?: string
  monospace?: boolean
  style?: StyleProp<ViewStyle>
}

// One line of text in Paper's TextField control (44, fill, radius md, 2 pt brand ring on focus); a
// caller's `style` can unframe it into a grouped list's row.
export function TextField({
  inputRef,
  leading,
  trailing,
  label,
  monospace = false,
  style,
  editable = true,
  onFocus,
  onBlur,
  ...inputProps
}: TextFieldProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useUiColors()
  const [focused, setFocused] = useState(false)
  const ownInputRef = useRef<TextInputInstance>(null)
  const bindInputRef = useCallback(
    (node: TextInputInstance | null) => {
      ownInputRef.current = node
      if (typeof inputRef === 'function') {
        return inputRef(node)
      }
      if (inputRef) {
        inputRef.current = node
      }
      return undefined
    },
    [inputRef]
  )
  return (
    <View
      style={[
        styles.field,
        label ? styles.labelledField : null,
        focused && editable && styles.focusedField,
        style
      ]}
    >
      {editable ? <FocusArea onPress={() => ownInputRef.current?.focus()} /> : null}
      {leading != null ? <View pointerEvents="none">{leading}</View> : null}
      {label ? (
        <View pointerEvents="none">
          <Text
            variant="body"
            tone={editable ? 'foreground' : 'faint'}
            className="min-w-18"
            numberOfLines={1}
          >
            {label}
          </Text>
        </View>
      ) : null}
      <TextInput
        ref={bindInputRef}
        editable={editable}
        placeholderTextColor={colors.faintForeground}
        selectionColor={colors.brand}
        cursorColor={colors.brand}
        style={[styles.fieldText, monospace && styles.mono, !editable && styles.disabledText]}
        accessibilityLabel={label}
        onFocus={(event) => {
          setFocused(true)
          onFocus?.(event)
        }}
        onBlur={(event) => {
          setFocused(false)
          onBlur?.(event)
        }}
        {...inputProps}
      />
      {trailing}
    </View>
  )
}
