import { useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
  type TextInputInstance
} from 'react-native'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useTextInputContentHeight } from '../../platform/text-input/text-input-content-height'
import { useCaretAfterOpeningText } from '../../platform/text-input/text-input-caret'
import { fitTextInputHeight } from '../../platform/text-input/text-input-fit-height'
import { ReadFirst } from '../bottom-drawer/ReadFirst'
import { ComposerSendButton } from './ComposerSendButton'
import {
  composerInputStylesSheet as stylesSheet,
  COMPOSER_LINE_HEIGHT,
  FORM_MESSAGE_MIN_HEIGHT,
  LARGE_LINE_HEIGHT,
  linesHeight,
  MESSAGE_MAX_HEIGHT,
  MESSAGE_MIN_HEIGHT
} from './composer-input-styles'
import { useThemedStyles } from '../../theme/themed-styles'

type MessageBoxProps = Omit<
  TextInputProps,
  'style' | 'placeholderTextColor' | 'selectionColor' | 'value' | 'onChangeText'
> & {
  value: string
  onChangeText: (text: string) => void
  inputRef?: RefObject<TextInputInstance | null>
  /** Shows the round Send button at the end of the action row. */
  onSend?: () => void
  canSend?: boolean
  sending?: boolean
  sendAccessibilityLabel?: string
  /** Controls at the start of the action row. */
  leading?: ReactNode
  /** Controls at the end of the action row, before Send. */
  trailing?: ReactNode
  monospace?: boolean
  /** One pill-shaped row with its controls beside the text, for short replies. */
  inline?: boolean
  /** How many lines a bare box opens at and grows to; 3 and 7 by default. */
  lines?: { min: number; max: number }
  /** Bigger words, for a raised card that is the screen's whole job. */
  large?: boolean
  /** Hides native input text while an overlay paints styled text (e.g. live dictation preview). */
  hideText?: boolean
  /** Drawn over the input frame without remounting the TextInput. */
  overlay?: (fieldHeight: number) => ReactNode
  style?: StyleProp<ViewStyle>
}

// The box of a field, for a list that keeps it over the keyboard.
const MESSAGE_BOX = { dataSet: { messageBox: '' } }

// Multi-line text in the chat composer's box, with its controls in a row underneath.
export function MessageBox({
  value,
  onChangeText,
  inputRef,
  onSend,
  canSend = value.trim().length > 0,
  sending,
  sendAccessibilityLabel,
  leading,
  trailing,
  monospace = false,
  inline = false,
  lines,
  large = false,
  hideText = false,
  overlay,
  style,
  editable = true,
  multiline = true,
  placeholder,
  ...inputProps
}: MessageBoxProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const ownRef = useRef<TextInputInstance>(null)
  const ref = inputRef ?? ownRef
  useCaretAfterOpeningText(ref, inputProps.autoFocus)
  const [fieldHeight, setFieldHeight] = useState(0)
  const contentHeight = useTextInputContentHeight(ref, value)
  const hasActions = leading !== undefined || trailing !== undefined || onSend !== undefined
  const lineHeight = large ? LARGE_LINE_HEIGHT : COMPOSER_LINE_HEIGHT
  const minHeight = lines
    ? linesHeight(lines.min, lineHeight)
    : hasActions
      ? MESSAGE_MIN_HEIGHT
      : FORM_MESSAGE_MIN_HEIGHT
  const maxHeight = lines ? linesHeight(lines.max, lineHeight) : MESSAGE_MAX_HEIGHT
  return (
    <View
      {...MESSAGE_BOX}
      style={[
        styles.box,
        // A box with its own controls is the chat composer; a bare one is a grouped row, like TextField.
        !hasActions && styles.formBox,
        inline && styles.inlineBox,
        style
      ]}
    >
      <View
        style={[inline ? styles.inlineText : undefined, overlay ? { overflow: 'hidden' } : null]}
        // React Native Web never observes a handler added after mount.
        onLayout={(event) => setFieldHeight(event.nativeEvent.layout.height)}
      >
        <TextInput
          ref={ref}
          value={value}
          onChangeText={onChangeText}
          editable={editable}
          multiline={multiline}
          placeholder={hideText ? undefined : placeholder}
          textAlignVertical="top"
          placeholderTextColor={large ? colors.answerCardPlaceholder : colors.textMuted}
          selectionColor={colors.accentBlue}
          style={[
            styles.messageText,
            large && styles.largeText,
            !hasActions && styles.formText,
            lines && { minHeight, maxHeight },
            monospace && styles.mono,
            contentHeight !== undefined &&
              fitTextInputHeight(Math.max(minHeight, contentHeight), maxHeight),
            hideText && { color: 'transparent' },
            !editable && styles.disabled
          ]}
          {...inputProps}
        />
        {overlay?.(fieldHeight)}
      </View>
      {hasActions ? (
        <View style={[styles.actionRow, inline && styles.inlineActions]}>
          {leading ? (
            <View style={inline ? styles.inlineLeadingActions : styles.leadingActions}>
              {leading}
            </View>
          ) : null}
          {trailing || onSend ? (
            <ReadFirst inBox style={[styles.trailingActions, !inline && styles.trailingActionsEnd]}>
              {trailing}
              {onSend ? (
                <ComposerSendButton
                  onPress={onSend}
                  canSend={canSend}
                  sending={sending}
                  label={sendAccessibilityLabel}
                />
              ) : null}
            </ReadFirst>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
