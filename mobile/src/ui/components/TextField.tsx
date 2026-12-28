import { useId, useRef, useState } from 'react'
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type NativeSyntheticEvent,
  type TargetedEvent,
  type TextInputInstance,
  type TextInputProps,
  type TextStyle
} from 'react-native'
import { useTextInputContentHeight } from '../../platform/text-input/text-input-content-height'
import { CancelCircleIcon } from '../icons/icon-set'
import { Icon } from '../icons/Icon'
import { borderWidth, controlHeight, hitTarget, radius, space } from '../theme/tokens'
import { textVariants } from '../theme/typography'
import { uiStyleSheet, useUiColors, useUiStyles } from '../theme/ui-theme'
import {
  KEEP_INPUT_FOCUS_PROPS,
  webCaretStyle,
  webDisabledInputStyle,
  webEllipsisStyle
} from './field-input'
import { Text } from './Text'

const CLEAR_BOX = 36
// Grows Paper's 36 pt Clear box to a real 44 pt target; the page ignores hitSlop.
const CLEAR_OUTSET = (hitTarget - CLEAR_BOX) / 2
// Three 22 pt lines inside 12 pt top and bottom insets.
const MULTILINE_MIN_HEIGHT = space[3] + 3 * textVariants.body.lineHeight + space[3]

export type TextFieldProps = Omit<
  TextInputProps,
  'style' | 'editable' | 'placeholderTextColor' | 'selectionColor' | 'value' | 'onChangeText'
> & {
  // Always visible above the field (HIG); also the input's accessible name.
  label: string
  value: string
  onChangeText: (text: string) => void
  // Helper text under the field; an error takes its place.
  description?: string
  // Says what to do next; draws the danger edge.
  error?: string
  disabled?: boolean
  // Shows the trailing Clear button while the field has text (single line only).
  clearLabel?: string
}

// Inside a ScrollView, set keyboardShouldPersistTaps="handled" or the first Clear tap only dismisses the keyboard.
export function TextField({
  label,
  value,
  onChangeText,
  description,
  error,
  disabled = false,
  clearLabel,
  multiline = false,
  onFocus,
  onBlur,
  ...inputProps
}: TextFieldProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const colors = useUiColors()
  const inputRef = useRef<TextInputInstance>(null)
  const [focused, setFocused] = useState(false)
  const contentHeight = useTextInputContentHeight(inputRef, value)
  const showClear = clearLabel !== undefined && !multiline && !disabled && value.length > 0
  const ring = disabled
    ? null
    : focused
      ? error === undefined
        ? styles.focusRing
        : styles.focusErrorRing
      : error === undefined
        ? null
        : styles.errorRing
  const message = error ?? description
  const messageId = useId()

  const handleFocus = (event: NativeSyntheticEvent<TargetedEvent>) => {
    setFocused(true)
    onFocus?.(event)
  }
  const handleBlur = (event: NativeSyntheticEvent<TargetedEvent>) => {
    setFocused(false)
    onBlur?.(event)
  }

  return (
    <View style={styles.root}>
      <Text variant="footnote" tone={disabled ? 'faintForeground' : 'mutedForeground'}>
        {label}
      </Text>
      <View style={styles.field}>
        <TextInput
          {...inputProps}
          ref={inputRef}
          value={value}
          onChangeText={onChangeText}
          onFocus={handleFocus}
          onBlur={handleBlur}
          editable={!disabled}
          multiline={multiline}
          textAlignVertical={multiline ? 'top' : undefined}
          placeholderTextColor={colors.faintForeground}
          selectionColor={colors.brand}
          aria-label={label}
          aria-disabled={disabled}
          aria-invalid={error !== undefined}
          aria-describedby={message === undefined ? undefined : messageId}
          // Native has no describedby; the hint reads the helper or error text after the label.
          accessibilityHint={message}
          style={[
            multiline ? styles.multilineInput : styles.input,
            showClear && styles.inputBeforeClear,
            disabled && styles.disabledText,
            multiline &&
              contentHeight !== undefined && {
                height: Math.max(MULTILINE_MIN_HEIGHT, contentHeight)
              }
          ]}
        />
        {showClear ? (
          <Pressable
            {...KEEP_INPUT_FOCUS_PROPS}
            role="button"
            aria-label={clearLabel}
            onPress={() => {
              onChangeText('')
              inputRef.current?.focus()
            }}
            style={styles.clear}
          >
            <Icon icon={CancelCircleIcon} size={20} tone="disabled" />
          </Pressable>
        ) : null}
        {ring ? <View pointerEvents="none" style={[styles.ring, ring]} /> : null}
      </View>
      {message !== undefined ? (
        <Text
          nativeID={messageId}
          variant="footnote"
          tone={error === undefined ? 'mutedForeground' : 'dangerText'}
        >
          {message}
        </Text>
      ) : null}
    </View>
  )
}

// UITextField sits a set lineHeight low on iOS; a single line centres itself in the 44 pt row instead.
const singleLineText: TextStyle = { ...textVariants.body, lineHeight: undefined }
// The page's own focus outline would draw over Paper's ring.
const noWebOutline: TextStyle = { outlineStyle: 'solid', outlineWidth: 0 }

const sheet = uiStyleSheet(({ colors }) => ({
  root: {
    gap: space[2]
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: controlHeight.default,
    borderRadius: radius.md,
    backgroundColor: colors.fill
  },
  input: {
    ...singleLineText,
    ...noWebOutline,
    ...webEllipsisStyle,
    ...webCaretStyle(colors.brand),
    flex: 1,
    alignSelf: 'stretch',
    minWidth: 0,
    paddingVertical: 0,
    paddingHorizontal: space[4],
    color: colors.foreground
  },
  inputBeforeClear: {
    paddingRight: space[2]
  },
  multilineInput: {
    ...textVariants.body,
    ...noWebOutline,
    ...webCaretStyle(colors.brand),
    flex: 1,
    minHeight: MULTILINE_MIN_HEIGHT,
    paddingVertical: space[3],
    paddingHorizontal: space[4],
    color: colors.foreground
  },
  disabledText: {
    ...webDisabledInputStyle(colors.faintForeground),
    color: colors.faintForeground
  },
  clear: {
    width: hitTarget,
    height: hitTarget,
    marginLeft: -CLEAR_OUTSET,
    marginRight: space[1] - CLEAR_OUTSET,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Drawn over the content so the 1–2 pt edge never moves the text.
  ring: {
    ...StyleSheet.absoluteFill,
    borderRadius: radius.md
  },
  focusRing: {
    borderWidth: borderWidth.focus,
    borderColor: colors.brandRing
  },
  focusErrorRing: {
    borderWidth: borderWidth.focus,
    borderColor: colors.danger
  },
  errorRing: {
    borderWidth: borderWidth.input,
    borderColor: colors.danger
  }
}))
