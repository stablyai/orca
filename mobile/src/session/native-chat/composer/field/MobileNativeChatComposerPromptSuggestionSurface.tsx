import { useCallback, useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { hitTarget } from '../../../../ui/theme/tokens'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerPillPlaceholder as PillPlaceholder } from './MobileNativeChatComposerPillPlaceholder'
import { MobileNativeChatPromptSuggestionGhost } from './MobileNativeChatPromptSuggestionGhost'
import {
  useMobileNativeChatLongPressDictation,
  type MobileNativeChatLongPressDictationInput
} from './use-mobile-native-chat-long-press-dictation'
import { useMobileNativeChatPromptSuggestionSwipe } from './use-mobile-native-chat-prompt-suggestion-swipe'

type Props = Omit<
  MobileNativeChatComposerFieldProps,
  | 'placeholder'
  | 'placeholderTextColor'
  | 'selectionColor'
  | 'multiline'
  | 'textAlignVertical'
  | 'minHeight'
  | 'onAcceptSuggestion'
  | 'longPressTarget'
> & {
  collapsed: boolean
  fieldPlaceholder: string
  promptSuggestion: string | null | undefined
  onAcceptSuggestion: (suggestion: string) => void
  longPress: MobileNativeChatLongPressDictationInput
}

// Keeps one stable tree so suggestions arriving or clearing never remount the TextInput.
export function MobileNativeChatComposerPromptSuggestionSurface({
  collapsed,
  fieldPlaceholder,
  promptSuggestion: rawPromptSuggestion,
  onAcceptSuggestion,
  dictationPreview,
  longPress,
  ...fieldProps
}: Props) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const promptSuggestion =
    rawPromptSuggestion &&
    rawPromptSuggestion.trim() !== '' &&
    fieldProps.value === '' &&
    !dictationPreview
      ? rawPromptSuggestion
      : undefined
  const [measuredHeight, setMeasuredHeight] = useState<number | undefined>(undefined)
  const showsGhost = promptSuggestion !== undefined
  if (!showsGhost && measuredHeight !== undefined) {
    setMeasuredHeight(undefined)
  }
  const ghostHeight = !collapsed && showsGhost ? measuredHeight : undefined

  const onMeasureHeight = useCallback((height: number) => {
    if (height > 0) {
      setMeasuredHeight((current) => (current === height ? current : height))
    }
  }, [])

  const acceptCurrent = useCallback(() => {
    if (promptSuggestion) {
      onAcceptSuggestion(promptSuggestion)
    }
  }, [onAcceptSuggestion, promptSuggestion])

  const swipe = useMobileNativeChatPromptSuggestionSwipe({
    suggestion: promptSuggestion,
    onAccept: onAcceptSuggestion
  })

  const press = useMobileNativeChatLongPressDictation(longPress, showsGhost ? hitTarget : 0)
  // Swipe goes last: each RNGH handler rewrites the surface's touch-action, and the swipe's must win.
  const gesture = useMemo(
    () => Gesture.Race(press.gesture, swipe.gesture),
    [press.gesture, swipe.gesture]
  )

  const showsPillPlaceholder = collapsed && !dictationPreview && !showsGhost

  return (
    <GestureHandlerRootView style={styles.root}>
      <GestureDetector gesture={gesture} touchAction="pan-y" userSelect="none" enableContextMenu>
        <View ref={press.surfaceRef} style={styles.surface}>
          <MobileNativeChatComposerField
            {...fieldProps}
            dictationPreview={dictationPreview}
            longPressTarget={press.enabled}
            // The pill or ghost overlay draws its own prompt; an empty field sizes to its placeholder.
            placeholder={collapsed || showsGhost ? undefined : fieldPlaceholder}
            minHeight={ghostHeight}
            onAcceptSuggestion={showsGhost ? acceptCurrent : undefined}
            accessibilityLabel={
              showsGhost ? promptSuggestion : collapsed ? fieldPlaceholder : undefined
            }
            accessibilityHint={
              showsGhost
                ? t('chat.composer.promptSuggestionHint', 'Swipe right to accept suggestion')
                : undefined
            }
            placeholderTextColor={colors.textMuted}
            selectionColor={colors.accentBlue}
            multiline
            // Why: never revoke `editable` — iOS resigns first responder on a focused
            // field, so a transient lock would yank the keyboard mid-typing (#10681).
            // The lock gates sending; the draft survives and rides the next send.
            textAlignVertical="top"
          />
          {showsGhost ? (
            <MobileNativeChatPromptSuggestionGhost
              suggestion={promptSuggestion}
              collapsed={collapsed}
              textStyle={swipe.textStyle}
              hintStyle={swipe.hintStyle}
              onAccept={acceptCurrent}
              onMeasureHeight={onMeasureHeight}
            />
          ) : null}
          {showsPillPlaceholder ? <PillPlaceholder text={fieldPlaceholder} /> : null}
        </View>
      </GestureDetector>
    </GestureHandlerRootView>
  )
}

const styles = StyleSheet.create({
  root: {
    width: '100%'
  },
  surface: {
    position: 'relative',
    width: '100%'
  }
})
