import { useContext, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { Text, TextInput, View, type TextInputInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type {
  MobileFilePreviewLineColumn,
  MobileFilePreviewPlace
} from './mobile-file-preview-line-column'
import { textOffsetForLineColumn } from './mobile-file-preview-line-column'
import { MobileFilePreviewPlaceContext } from './mobile-file-preview-place'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWindowBottomKeyboardHeight } from '../../platform/keyboard/use-window-bottom-keyboard-height'
import {
  placeTextInputCaret,
  readTextInputCaret,
  useTextInputCaretInSight
} from '../../platform/text-input/text-input-caret'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

type Props = {
  title: string
  draftContent: string
  lineColumn: MobileFilePreviewLineColumn | null
  /** Opened by a tap on Edit, so typing can start at once. */
  autoFocus: boolean
  saveError?: string
  onDraftChange: (content: string) => void
}

export function MobileFilePreviewEditableSource({
  title,
  draftContent,
  lineColumn,
  autoFocus,
  saveError,
  onDraftChange
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const insets = useSafeAreaInsets()
  const keyboardHeight = useWindowBottomKeyboardHeight(insets.bottom)
  const t = useMobileTranslation()
  const inputRef = useRef<TextInputInstance>(null)
  const place = useContext(MobileFilePreviewPlaceContext)
  const start = place?.start ?? null
  useTextInputCaretInSight(inputRef)

  const placeCaret = useEffectEvent(() => {
    const target =
      start && start.line !== lineColumn?.line ? { ...start, column: null } : lineColumn
    placeTextInputCaret(
      inputRef.current,
      target ? textOffsetForLineColumn(draftContent, target) : 0,
      {
        top: start ? start.top : lineColumn ? null : 0,
        focus: autoFocus
      }
    )
  })
  // Once per link; from then on the caret is the person's.
  useLayoutEffect(() => placeCaret(), [lineColumn?.line, lineColumn?.column])

  useImperativeHandle(place?.readRef, () => (): MobileFilePreviewPlace | null => {
    const caret = readTextInputCaret(inputRef.current)
    return caret && { line: draftContent.slice(0, caret.offset).split('\n').length, top: caret.top }
  })

  return (
    <View
      style={[
        styles.editContainer,
        {
          paddingBottom:
            keyboardHeight > 0 ? keyboardHeight + spacing.sm : insets.bottom + spacing.lg
        }
      ]}
    >
      {saveError ? <Text style={styles.saveErrorText}>{saveError}</Text> : null}
      <TextInput
        ref={inputRef}
        style={styles.editInput}
        value={draftContent}
        onChangeText={onDraftChange}
        multiline
        textAlignVertical="top"
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={t('files.filePreviewEditableSource.editorLabel', '{{title}} editor', {
          title
        })}
      />
    </View>
  )
}
