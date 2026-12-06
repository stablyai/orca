import { useEffect, useRef, useState } from 'react'
import type { TextInputInstance, TextInputProps } from 'react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { runAfterInteractions } from '../../platform/after-interactions'
import { ClearGlyph, SearchGlyph } from '../glyphs'
import { Icon } from '../icon'
import { cn, MotionSurface, Pressable, TextInput, View } from '../primitives'
import { pressScaleStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'
import { Text } from './Text'

// Paper Components › SearchField (UISearchController, M3 search bar). A 44 fill capsule with a 20
// search icon; Cancel trails outside it while search is active, clear ✕ inside while there's a query.

export type SearchFieldProps = {
  value: string
  onChangeText: (text: string) => void
  // Names the scope ("Search agents").
  placeholder: string
  clearAccessibilityLabel: string
  // Shown trailing while the field is focused or holds a query; pressing it blurs and calls onCancel.
  cancelLabel?: string
  onCancel?: () => void
  // Inline under a page title (16 margins, 8 above, 16 below), or pinned at the bottom of a screen
  // where search is the main task. Omit for a bare field.
  placement?: 'inline' | 'bottom'
  // With placement bottom: the safe-area bottom inset the row sits on.
  bottomInset?: number
  autoFocus?: boolean
  // Re-runs the delayed focus when it changes (e.g. each time search opens).
  focusKey?: unknown
  editable?: boolean
  returnKeyType?: TextInputProps['returnKeyType']
  onSubmitEditing?: TextInputProps['onSubmitEditing']
  onFocus?: TextInputProps['onFocus']
  onBlur?: TextInputProps['onBlur']
  accessibilityLabel?: string
  testID?: string
}

// Native autoFocus alone often shows a caret without the keyboard; focus once the opening settles.
const AUTO_FOCUS_DELAY_MS = 120
// The 20 clear icon grows to a 44 touch box.
const CLEAR_HIT_SLOP = 12

export function SearchField({
  value,
  onChangeText,
  placeholder,
  clearAccessibilityLabel,
  cancelLabel,
  onCancel,
  placement,
  bottomInset = 0,
  autoFocus = false,
  focusKey,
  editable = true,
  returnKeyType = 'search',
  onSubmitEditing,
  onFocus,
  onBlur,
  accessibilityLabel,
  testID
}: SearchFieldProps) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const inputRef = useRef<TextInputInstance>(null)
  const [focused, setFocused] = useState(false)
  const hasQuery = value.length > 0
  const showCancel = cancelLabel !== undefined && (focused || hasQuery)

  useEffect(() => {
    if (!autoFocus || !editable) {
      return undefined
    }
    let timeout: ReturnType<typeof setTimeout> | undefined
    const task = runAfterInteractions(() => {
      timeout = setTimeout(() => inputRef.current?.focus(), AUTO_FOCUS_DELAY_MS)
    })
    return () => {
      task.cancel()
      if (timeout) {
        clearTimeout(timeout)
      }
    }
  }, [autoFocus, editable, focusKey])

  const clear = () => {
    onChangeText('')
    // The clear button takes focus; give it back so typing carries on.
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const cancel = () => {
    inputRef.current?.blur()
    onCancel?.()
  }

  const field = (
    <View className="flex-row items-center gap-3">
      <View
        className={cn(
          'h-11 min-w-0 flex-1 basis-0 flex-row items-center gap-2 rounded-full bg-fill pl-4',
          hasQuery ? 'pr-3' : 'pr-4'
        )}
      >
        {editable ? <FocusArea onPress={() => inputRef.current?.focus()} /> : null}
        <Icon icon={SearchGlyph} size={20} color={colors.faintForeground} />
        <TextInput
          ref={inputRef}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.faintForeground}
          selectionColor={colors.brand}
          cursorColor={colors.brand}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus={autoFocus}
          editable={editable}
          returnKeyType={returnKeyType}
          onSubmitEditing={onSubmitEditing}
          onFocus={(event) => {
            setFocused(true)
            onFocus?.(event)
          }}
          onBlur={(event) => {
            setFocused(false)
            onBlur?.(event)
          }}
          clearButtonMode="never"
          numberOfLines={1}
          accessibilityLabel={accessibilityLabel ?? placeholder}
          testID={testID}
          className="min-w-0 flex-1 basis-0 p-0 text-body text-ellipsis text-foreground outline-0"
        />
        {hasQuery ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={clearAccessibilityLabel}
            onPress={clear}
            hitSlop={CLEAR_HIT_SLOP}
          >
            <Icon icon={ClearGlyph} size={20} color={colors.faintForeground} />
          </Pressable>
        ) : null}
      </View>
      {showCancel ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={cancelLabel}
          onPress={cancel}
          className="h-11 shrink-0 justify-center"
        >
          {({ pressed }) => (
            <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
              <Text variant="body" numberOfLines={1}>
                {cancelLabel}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      ) : null}
    </View>
  )

  if (placement === 'inline') {
    return <View className="px-4 pt-2 pb-4">{field}</View>
  }
  if (placement === 'bottom') {
    return (
      <View className="px-4 pt-2" style={{ paddingBottom: bottomInset }}>
        {field}
      </View>
    )
  }
  return field
}

// A tap anywhere on the field, not just on the text, focuses it.
export function FocusArea({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessible={false}
      focusable={false}
      tabIndex={-1}
      onPress={onPress}
      className="absolute inset-0"
    />
  )
}
