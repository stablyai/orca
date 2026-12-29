import { Maximize2, TextWrap } from 'lucide-react-native'
import { memo, useContext, useEffect, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { NATIVE_CHAT_CODE_DATASET } from '../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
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
import { MobileMarkdownEdgeFadeScroll } from './MobileMarkdownEdgeFadeScroll'
import { MobileMarkdownCodeViewer } from './MobileMarkdownCodeViewer'
import { MobileMarkdownCodeViewerOpenContext } from './MobileMarkdownCodeViewerHost'
import { useThemedStyles } from '../../../theme/themed-styles'

const CODE_PROPS = { dataSet: NATIVE_CHAT_CODE_DATASET }

export const MobileMarkdownCodeBlock = memo(function MobileMarkdownCodeBlock({
  code,
  language,
  codeText,
  textScale,
  sourceLine,
  fadeColor,
  streaming = false
}: {
  code: string
  language: string | undefined
  /** The ramp's code size and leading. */
  codeText: { fontSize: number; lineHeight: number }
  textScale: number
  /** The fence's line in the message; with the chat row it names this block's wrap choice. */
  sourceLine?: number
  /** The ramp's opaque ground where long lines scroll on; transparent draws no fade. */
  fadeColor: string
  /** Defer full lowlight highlighting while an open code fence is actively streaming tokens. */
  streaming?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [fullscreen, setFullscreen] = useState(false)
  const openViewer = useContext(MobileMarkdownCodeViewerOpenContext)
  const label = language || t('components.markdownBlocks.codeLabel', 'Code')
  // In chat the transcript keeps the wrap choice, never persisted; elsewhere it is local.
  const rowKey = useContext(MobileNativeChatMarkdownRowKeyContext)
  const viewerSourceKey = rowKey && sourceLine !== undefined ? `${rowKey}:${sourceLine}` : undefined
  const [wrapped, setWrapped] = useMobileNativeChatDisclosure(
    rowKey && sourceLine !== undefined ? `code-wrap:${rowKey}:${sourceLine}` : undefined,
    false
  )
  const segments = useMemo(
    () =>
      !streaming && language ? highlightMobileCode(code, language.toLowerCase()).segments : null,
    [code, language, streaming]
  )
  const viewerContent = useMemo(
    () => ({ code, label, segments, codeText, textScale }),
    [code, label, segments, codeText.fontSize, codeText.lineHeight, textScale]
  )
  useEffect(() => {
    if (openViewer && viewerSourceKey) {
      openViewer.update(viewerSourceKey, viewerContent)
    }
  }, [openViewer, viewerSourceKey, viewerContent])
  const metrics = [styles.codeText, codeText, scaledMarkdownText(codeText, textScale)]
  const lines = (
    <MarkdownText
      selectable
      {...CODE_PROPS}
      style={[metrics, styles.codeLines, wrapped && styles.codeLinesWrapped]}
    >
      {segments ? <MobileSyntaxSegments segments={segments} /> : code}
    </MarkdownText>
  )
  const languageSize = Math.max(styles.codeLanguage.fontSize, codeText.fontSize) * textScale
  const wrapLabel = wrapped
    ? t('components.markdownBlocks.disableLineWrap', 'Disable line wrap')
    : t('components.markdownBlocks.wrapLines', 'Wrap lines')
  // The language, wrap and copy, as the big chat apps draw a code block: no gutter of line numbers.
  return (
    <View style={styles.codeBlock}>
      <View style={styles.codeHeader}>
        <Text numberOfLines={1} style={[styles.codeLanguage, { fontSize: languageSize }]}>
          {label}
        </Text>
        {/* An open fence keeps its buttons from its first line, so the header never grows. */}
        {code || streaming ? (
          <View style={styles.codeActions}>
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
            <MobileSourceCopyButton
              text={code}
              padded
              accessibilityLabel={t('components.markdownBlocks.copyCode', 'Copy code')}
            />
            {code ? (
              <Pressable
                style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
                accessibilityRole="button"
                accessibilityLabel={t(
                  'chat.nativeChatVisual.openFullscreen',
                  'Open {{title}} full screen',
                  {
                    title: label
                  }
                )}
                onPress={() => {
                  if (openViewer && viewerSourceKey) {
                    openViewer.open(viewerSourceKey, viewerContent)
                  } else {
                    setFullscreen(true)
                  }
                }}
              >
                <Maximize2 {...chatActionIcon} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
      {fullscreen ? (
        <MobileMarkdownCodeViewer
          code={code}
          label={label}
          segments={segments}
          codeText={codeText}
          textScale={textScale}
          onClose={() => setFullscreen(false)}
        />
      ) : null}
      <View style={styles.codeBody}>
        {wrapped ? (
          lines
        ) : (
          <MobileMarkdownEdgeFadeScroll fadeColor={fadeColor}>{lines}</MobileMarkdownEdgeFadeScroll>
        )}
      </View>
    </View>
  )
})
