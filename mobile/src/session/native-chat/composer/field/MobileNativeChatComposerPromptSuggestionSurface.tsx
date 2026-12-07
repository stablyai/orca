import { useCallback, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerPillPlaceholder as PillPlaceholder } from './MobileNativeChatComposerPillPlaceholder'
import { MobileNativeChatPromptSuggestionGhost } from './MobileNativeChatPromptSuggestionGhost'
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
> & {
  collapsed: boolean
  fieldPlaceholder: string
  promptSuggestion: string | null | undefined
  onAcceptSuggestion: (suggestion: string) => void
}

// Keeps one stable tree so suggestions arriving or clearing never remount the TextInput.
export function MobileNativeChatComposerPromptSuggestionSurface({
  collapsed,
  fieldPlaceholder,
  promptSuggestion: rawPromptSuggestion,
  onAcceptSuggestion,
  dictationPreview,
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
  const [measuredGhost, setMeasuredGhost] = useState<{ suggestion: string; height: number } | null>(
    null
  )
  const ghostHeight =
    !collapsed && promptSuggestion && measuredGhost?.suggestion === promptSuggestion
      ? measuredGhost.height
      : undefined

  const onMeasureHeight = useCallback(
    (height: number) => {
      if (!promptSuggestion) {
        return
      }
      setMeasuredGhost((current) =>
        current?.suggestion === promptSuggestion && current.height === height
          ? current
          : { suggestion: promptSuggestion, height }
      )
    },
    [promptSuggestion]
  )

  const acceptCurrent = useCallback(() => {
    if (promptSuggestion) {
      onAcceptSuggestion(promptSuggestion)
    }
  }, [onAcceptSuggestion, promptSuggestion])

  const swipe = useMobileNativeChatPromptSuggestionSwipe({
    suggestion: promptSuggestion,
    onAccept: onAcceptSuggestion
  })

  const showsGhost = promptSuggestion !== undefined
  const showsPillPlaceholder = collapsed && !dictationPreview && !showsGhost

  return (
    <GestureHandlerRootView style={styles.root}>
      <GestureDetector
        gesture={swipe.gesture}
        touchAction="pan-y"
        userSelect="auto"
        enableContextMenu
      >
        <View style={styles.surface}>
          <MobileNativeChatComposerField
            {...fieldProps}
            dictationPreview={dictationPreview}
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
              onMeasureHeight={collapsed ? undefined : onMeasureHeight}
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
