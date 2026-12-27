import { useRef, useState } from 'react'
import {
  Platform,
  Pressable,
  TextInput,
  View,
  type HostInstance,
  type NativeSyntheticEvent,
  type TargetedEvent,
  type TextInputInstance,
  type TextInputProps,
  type TextStyle
} from 'react-native'
import { CancelCircleIcon, Search01Icon } from '../icons/icon-set'
import { Icon } from '../icons/Icon'
import { controlHeight, hitTarget, radius, space } from '../theme/tokens'
import { textVariants } from '../theme/typography'
import { uiStyleSheet, useUiColors, useUiStyles } from '../theme/ui-theme'
import { KEEP_INPUT_FOCUS_PROPS, webCaretStyle, webEllipsisStyle } from './field-input'
import { Text } from './Text'

const ICON_SIZE = 20
// Grows the 20 pt Clear icon to a real 44 pt target; the page ignores hitSlop.
const CLEAR_OUTSET = (hitTarget - ICON_SIZE) / 2

export type SearchFieldProps = Omit<
  TextInputProps,
  'style' | 'placeholderTextColor' | 'selectionColor' | 'value' | 'onChangeText' | 'multiline'
> & {
  value: string
  onChangeText: (text: string) => void
  // Names the scope, e.g. "Search agents" (HIG); also the input's accessible name.
  placeholder: string
  clearLabel: string
  cancelLabel: string
  onCancel?: () => void
}

// Inside a ScrollView, set keyboardShouldPersistTaps="handled" or the first Clear or Cancel tap only dismisses the keyboard.
export function SearchField({
  value,
  onChangeText,
  placeholder,
  clearLabel,
  cancelLabel,
  onCancel,
  onFocus,
  onBlur,
  ...inputProps
}: SearchFieldProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const colors = useUiColors()
  const rootRef = useRef<HostInstance>(null)
  const inputRef = useRef<TextInputInstance>(null)
  const [active, setActive] = useState(false)
  const showClear = value.length > 0

  const handleFocus = (event: NativeSyntheticEvent<TargetedEvent>) => {
    setActive(true)
    onFocus?.(event)
  }
  const leave = (event: { nativeEvent: unknown }) => {
    if (!focusMovesWithin(rootRef.current, event)) {
      setActive(false)
    }
  }
  const handleBlur = (event: NativeSyntheticEvent<TargetedEvent>) => {
    leave(event)
    onBlur?.(event)
  }
  // UISearchBar's clear keeps the search going.
  const clear = () => {
    onChangeText('')
    inputRef.current?.focus()
  }
  // UISearchController's Cancel empties the query and ends the search.
  const cancel = () => {
    onChangeText('')
    setActive(false)
    inputRef.current?.blur()
    onCancel?.()
  }

  return (
    <View ref={rootRef} style={styles.root}>
      <View style={[styles.capsule, showClear && styles.capsuleWithClear]}>
        <Icon icon={Search01Icon} size={ICON_SIZE} tone="disabled" />
        <TextInput
          role="searchbox"
          enterKeyHint="search"
          aria-label={placeholder}
          {...inputProps}
          ref={inputRef}
          value={value}
          onChangeText={onChangeText}
          onFocus={handleFocus}
          onBlur={handleBlur}
          placeholder={placeholder}
          placeholderTextColor={colors.faintForeground}
          selectionColor={colors.brand}
          style={styles.input}
        />
        {showClear ? (
          <Pressable
            {...KEEP_INPUT_FOCUS_PROPS}
            role="button"
            aria-label={clearLabel}
            onPress={clear}
            onBlur={leave}
            style={styles.clear}
          >
            <Icon icon={CancelCircleIcon} size={ICON_SIZE} tone="disabled" />
          </Pressable>
        ) : null}
      </View>
      {active ? (
        <Pressable
          {...KEEP_INPUT_FOCUS_PROPS}
          role="button"
          onPress={cancel}
          onBlur={leave}
          style={styles.cancel}
        >
          <Text>{cancelLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

// Keyboard focus moving from the input to Clear or Cancel on the page keeps the search open.
function focusMovesWithin(root: unknown, event: { nativeEvent: unknown }): boolean {
  if (Platform.OS !== 'web') {
    return false
  }
  const { nativeEvent } = event
  const next =
    typeof nativeEvent === 'object' && nativeEvent !== null && 'relatedTarget' in nativeEvent
      ? nativeEvent.relatedTarget
      : null
  return root instanceof Node && next instanceof Node && root.contains(next)
}

// UITextField sits a set lineHeight low on iOS; a single line centres itself in the capsule instead.
const singleLineText: TextStyle = { ...textVariants.body, lineHeight: undefined }

const sheet = uiStyleSheet(({ colors }) => ({
  root: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3]
  },
  capsule: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    minHeight: controlHeight.default,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    backgroundColor: colors.fill
  },
  capsuleWithClear: {
    paddingRight: space[3]
  },
  input: {
    ...singleLineText,
    ...webEllipsisStyle,
    ...webCaretStyle(colors.brand),
    // The caret is the only focus sign (Paper draws no ring), so the page's outline goes.
    outlineStyle: 'solid',
    outlineWidth: 0,
    flex: 1,
    alignSelf: 'stretch',
    minWidth: 0,
    padding: 0,
    color: colors.foreground
  },
  clear: {
    width: hitTarget,
    height: hitTarget,
    marginHorizontal: -CLEAR_OUTSET,
    alignItems: 'center',
    justifyContent: 'center'
  },
  cancel: {
    minHeight: hitTarget,
    justifyContent: 'center'
  }
}))
