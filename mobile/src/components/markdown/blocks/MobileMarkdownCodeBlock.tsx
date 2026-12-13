import { TextWrap } from 'lucide-react-native'
import { memo, useContext, useMemo } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { highlightMobileCode } from '../../../files/session-documents/mobile-file-syntax'
import {
  MobileNativeChatMarkdownRowKeyContext,
  useMobileNativeChatDisclosure
} from '../../../session/native-chat/transcript/viewport/mobile-native-chat-disclosure-store'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileSyntaxSegments } from '../../code-presentation/MobileSyntaxSegments'
import {
  chatActionIcon,
  MobileSourceCopyButton,
  paddedIconButton
} from '../../code-presentation/MobileSourceCopyButton'
import { scaledMarkdownText, stylesSheet } from '../mobile-markdown-styles'
import { MarkdownText } from '../mobile-markdown-text'
import { useThemedStyles } from '../../../theme/themed-styles'

function countCodeLines(code: string): number {
  let count = 1
  for (let index = code.indexOf('\n'); index !== -1; index = code.indexOf('\n', index + 1)) {
    count += 1
  }
  return count
}

export const MobileMarkdownCodeBlock = memo(function MobileMarkdownCodeBlock({
  code,
  language,
  codeText,
  textScale,
  sourceLine,
  streaming = false
}: {
  code: string
  language: string | undefined
  /** The ramp's code size and leading. */
  codeText: { fontSize: number; lineHeight: number }
  textScale: number
  /** The fence's line in the message; with the chat row it names this block's wrap choice. */
  sourceLine?: number
  /** Defer full lowlight highlighting while an open code fence is actively streaming tokens. */
  streaming?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // In chat the transcript keeps the wrap choice, never persisted; elsewhere it is local.
  const rowKey = useContext(MobileNativeChatMarkdownRowKeyContext)
  const [wrapped, setWrapped] = useMobileNativeChatDisclosure(
    rowKey && sourceLine !== undefined ? `code-wrap:${rowKey}:${sourceLine}` : undefined,
    false
  )
  const segments = useMemo(
    () =>
      !streaming && language ? highlightMobileCode(code, language.toLowerCase()).segments : null,
    [code, language, streaming]
  )
  const lineNumbers = useMemo(
    () => Array.from({ length: countCodeLines(code) }, (_, index) => index + 1).join('\n'),
    [code]
  )
  const metrics = [styles.codeText, codeText, scaledMarkdownText(codeText, textScale)]
  const lines = (
    <MarkdownText
      selectable
      style={[metrics, styles.codeLines, wrapped && styles.codeLinesWrapped]}
    >
      {segments ? <MobileSyntaxSegments segments={segments} /> : code}
    </MarkdownText>
  )
  const wrapLabel = wrapped
    ? t('components.markdownBlocks.disableLineWrap', 'Disable line wrap')
    : t('components.markdownBlocks.wrapLines', 'Wrap lines')
  return (
    <View style={styles.codeBlock}>
      <View style={styles.codeHeader}>
        <Text numberOfLines={1} style={styles.codeLanguage}>
          {language || t('components.markdownBlocks.codeLabel', 'Code')}
        </Text>
        <View style={styles.codeActions}>
          {code ? (
            <Pressable
              style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
              accessibilityRole="button"
              accessibilityLabel={wrapLabel}
              accessibilityState={{ selected: wrapped }}
              aria-pressed={wrapped}
              onPress={() => setWrapped(!wrapped)}
            >
              <View style={[styles.codeWrapButton, wrapped && styles.codeWrapButtonOn]}>
                <TextWrap
                  {...chatActionIcon}
                  color={wrapped ? colors.textPrimary : colors.textMuted}
                />
              </View>
            </Pressable>
          ) : null}
          {code ? (
            <MobileSourceCopyButton
              text={code}
              padded
              accessibilityLabel={t('components.markdownBlocks.copyCode', 'Copy code')}
            />
          ) : null}
        </View>
      </View>
      <View style={[styles.codeBody, wrapped && styles.codeBodyWrapped]}>
        {/* A separate column, so selecting or copying the code never picks up line numbers.
            Wrapped lines would drift from it, so wrapping drops it. */}
        {code && !wrapped ? (
          <Text selectable={false} aria-hidden style={[metrics, styles.codeLineNumbers]}>
            {lineNumbers}
          </Text>
        ) : null}
        {wrapped ? (
          lines
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {lines}
          </ScrollView>
        )}
      </View>
    </View>
  )
})
