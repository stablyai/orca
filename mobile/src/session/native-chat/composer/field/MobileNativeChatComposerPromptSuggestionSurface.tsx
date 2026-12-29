import { useCallback, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatComposerField } from './MobileNativeChatComposerField'
import { isSpaceKeyText } from './mobile-native-chat-composer-field-key'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerPillPlaceholder as PillPlaceholder } from './MobileNativeChatComposerPillPlaceholder'
import { MobileNativeChatPromptSuggestionGhost } from './MobileNativeChatPromptSuggestionGhost'
import { MobileNativeChatSpaceToAcceptHint } from './MobileNativeChatSpaceToAcceptHint'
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
  focused: boolean
  fieldPlaceholder: string
  promptSuggestion: string | null | undefined
  onAcceptSuggestion: (suggestion: string) => void
}

// Keeps one stable tree so suggestions arriving or clearing never remount the TextInput.
export function MobileNativeChatComposerPromptSuggestionSurface({
  collapsed,
  focused,
  fieldPlaceholder,
  promptSuggestion: rawPromptSuggestion,
  onAcceptSuggestion,
  onChangeText,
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
  const [measuredHeight, setMeasuredHeight] = useState<number | undefined>(undefined)
  const showsGhost = promptSuggestion !== undefined
  if (!showsGhost && measuredHeight !== undefined) {
    setMeasuredHeight(undefined)
  }
  const ghostHeight = !collapsed && showsGhost ? measuredHeight : undefined
  const [spaceHintHeight, setSpaceHintHeight] = useState(0)
  const showsSpaceHint = focused && ghostHeight !== undefined
  const [surfaceHeight, setSurfaceHeight] = useState(0)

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

  const changeText = (text: string): void => {
    if (showsGhost && isSpaceKeyText(text)) {
      acceptCurrent()
      return
    }
    onChangeText?.(text)
  }

  const swipe = useMobileNativeChatPromptSuggestionSwipe({
    suggestion: promptSuggestion,
    onAccept: onAcceptSuggestion
  })

  const showsPillPlaceholder = collapsed && !dictationPreview && !showsGhost

  return (
    <GestureHandlerRootView style={styles.root}>
      <GestureDetector
        gesture={swipe.gesture}
        touchAction="pan-y"
        userSelect="auto"
        enableContextMenu
      >
        <View
          style={styles.surface}
          onLayout={(event) => setSurfaceHeight(Math.ceil(event.nativeEvent.layout.height))}
        >
          <MobileNativeChatComposerField
            {...fieldProps}
            onChangeText={changeText}
            dictationPreview={dictationPreview}
            // The pill or ghost overlay draws its own prompt; an empty field sizes to its placeholder.
            placeholder={collapsed || showsGhost ? undefined : fieldPlaceholder}
            minHeight={showsSpaceHint ? ghostHeight + spaceHintHeight : ghostHeight}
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
          {showsSpaceHint ? (
            <MobileNativeChatSpaceToAcceptHint
              top={ghostHeight}
              fits={surfaceHeight >= ghostHeight + spaceHintHeight}
              onMeasureHeight={setSpaceHintHeight}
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
