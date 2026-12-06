import type { Ref } from 'react'
import {
  TextInput,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type TextInputInstance
} from 'react-native'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { composerInputStylesSheet as stylesSheet } from './composer-input-styles'
import { useThemedStyles } from '../../theme/themed-styles'

type FieldTextInputProps = Omit<
  TextInputProps,
  'style' | 'placeholderTextColor' | 'selectionColor'
> & {
  ref?: Ref<TextInputInstance>
  /** Size, padding and type; the fill and radius are the field's own. */
  style?: StyleProp<TextStyle>
}

// A field drawn on the TextInput itself (Paper's TextField fill and radius), for boxes that set their own size.
export function FieldTextInput({ style, ...inputProps }: FieldTextInputProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useUiColors()
  return (
    <TextInput
      placeholderTextColor={colors.faintForeground}
      selectionColor={colors.brand}
      cursorColor={colors.brand}
      {...inputProps}
      style={[styles.fieldInput, style]}
    />
  )
}
