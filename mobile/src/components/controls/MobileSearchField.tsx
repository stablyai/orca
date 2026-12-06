import { useEffect, useRef } from 'react'
import type { StyleProp, TextInputProps, ViewStyle, TextInputInstance } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { runAfterInteractions } from '../../platform/after-interactions'
import { FocusArea } from '../../ui/components/SearchField'
import { ClearGlyph, SearchGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { cn, Pressable, TextInput, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'

// The 20 clear icon grows to a 44 touch box.
const CLEAR_HIT_SLOP = 12
// Delay focus until opening chrome settles; native autoFocus alone often shows caret without iOS/Android keyboard.
const SEARCH_AUTO_FOCUS_DELAY_MS = 120

type MobileSearchFieldProps = {
  value: string
  onChangeText: (text: string) => void
  placeholder: string
  onClear?: () => void
  /** Override clear-button visibility (default: value is non-empty). */
  showClear?: boolean
  clearAccessibilityLabel?: string
  autoFocus?: boolean
  /** Re-run delayed focus when this identity changes (e.g. each time search opens). */
  focusKey?: unknown
  returnKeyType?: TextInputProps['returnKeyType']
  onSubmitEditing?: TextInputProps['onSubmitEditing']
  onBlur?: TextInputProps['onBlur']
  onFocus?: TextInputProps['onFocus']
  editable?: boolean
  accessibilityLabel?: string
  style?: StyleProp<ViewStyle>
}

export function MobileSearchField({
  value,
  onChangeText,
  placeholder,
  onClear,
  showClear,
  clearAccessibilityLabel,
  autoFocus = false,
  focusKey,
  returnKeyType = 'search',
  onSubmitEditing,
  onBlur,
  onFocus,
  editable = true,
  accessibilityLabel,
  style
}: MobileSearchFieldProps) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const inputRef = useRef<TextInputInstance>(null)
  const clearVisible = showClear ?? value.length > 0

  useEffect(() => {
    if (!autoFocus || !editable) {
      return
    }

    let timeout: ReturnType<typeof setTimeout> | undefined
    // Wait for press/layout completion before focusing so soft keyboard appears.
    const task = runAfterInteractions(() => {
      timeout = setTimeout(() => {
        inputRef.current?.focus()
      }, SEARCH_AUTO_FOCUS_DELAY_MS)
    })

    return () => {
      task.cancel()
      if (timeout) {
        clearTimeout(timeout)
      }
    }
  }, [autoFocus, editable, focusKey])

  function handleClear() {
    if (onClear) {
      onClear()
    } else {
      onChangeText('')
    }
    // Clear chip steals focus; restore it so typing can continue without another tap.
    requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
  }

  // Paper SearchField: a 44 fill capsule, 20 search icon, clear ✕ inside while it shows.
  return (
    <View
      className={cn(
        'h-11 flex-row items-center gap-2 rounded-full bg-fill pl-4',
        clearVisible ? 'pr-3' : 'pr-4'
      )}
      style={style}
    >
      {editable ? <FocusArea onPress={() => inputRef.current?.focus()} /> : null}
      <View pointerEvents="none">
        <Icon icon={SearchGlyph} size={20} color={colors.faintForeground} />
      </View>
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
        // Still request native auto-focus; the delayed ref focus is the reliable path.
        autoFocus={autoFocus}
        showSoftInputOnFocus
        editable={editable}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        onBlur={onBlur}
        onFocus={onFocus}
        clearButtonMode="never"
        numberOfLines={1}
        accessibilityLabel={accessibilityLabel ?? placeholder}
        className={cn(
          // Positioned, or the page paints the input under the focus area.
          'relative min-w-0 flex-1 basis-0 self-stretch p-0 text-body text-ellipsis outline-0',
          editable ? 'text-foreground' : 'text-faint-foreground'
        )}
      />
      {clearVisible ? (
        <Pressable
          onPress={handleClear}
          hitSlop={CLEAR_HIT_SLOP}
          accessibilityRole="button"
          accessibilityLabel={
            clearAccessibilityLabel ?? t('components.searchField.clearSearch', 'Clear search')
          }
        >
          <Icon icon={ClearGlyph} size={20} color={colors.faintForeground} />
        </Pressable>
      ) : null}
    </View>
  )
}
