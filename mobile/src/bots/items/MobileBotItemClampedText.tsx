import { useState } from 'react'
import { Pressable, Text, View, useWindowDimensions } from 'react-native'
import { MobileNativeChatMarkdown } from '../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { textCollapses } from '../../../../src/shared/list-overflow'
import {
  scaledMarkdownText,
  stylesSheet as markdownStylesSheet
} from '../../components/markdown/mobile-markdown-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../platform/text-selection/inline-text-selection'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

const DESCRIPTION_LINES = 3
const COMMENT_LINES = 4
// The row itself is the 44pt tap target: hitSlop works on native only, and this page also renders on the web.
const MIN_TAP_SIZE = 44

export function MobileBotItemClampedText({
  kind,
  text,
  textScale = 1,
  lineSpacing = 1,
  onExpand
}: {
  kind: 'description' | 'comment'
  text: string
  textScale?: number
  lineSpacing?: number
  onExpand?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const markdownStyles = useThemedStyles(markdownStylesSheet)
  const { fontScale } = useWindowDimensions()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [height, setHeight] = useState(0)
  const scale = (fontScale > 0 ? fontScale : 1) * textScale
  const lineHeight =
    scaledMarkdownText(markdownStyles.paragraph, scale, lineSpacing)?.lineHeight ??
    markdownStyles.paragraph.lineHeight
  const description = kind === 'description'
  const clampedHeight = (description ? DESCRIPTION_LINES : COMMENT_LINES) * lineHeight
  const clamps = textCollapses(height, clampedHeight, lineHeight)
  return (
    // The disclosure row's height is the space under the text; without it, the header's own bottom pad.
    <View style={description ? [styles.description, !clamps && styles.settled] : undefined}>
      <View style={!open && clamps ? [styles.clamped, { maxHeight: clampedHeight }] : undefined}>
        <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <MobileNativeChatMarkdown
            content={text}
            rangeSelectable={INLINE_TEXT_SELECTION}
            textScale={textScale}
            lineSpacing={lineSpacing}
            tone={description ? 'quiet' : 'default'}
          />
        </View>
      </View>
      {clamps ? (
        <Pressable
          onPress={() => {
            if (!open) {
              onExpand?.()
            }
            setOpen(!open)
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          style={({ pressed }) => [styles.disclosure, pressed && pressedStyle]}
        >
          <Text style={styles.disclosureLabel}>
            {open
              ? t('bots.items.view.showLess', 'Show less')
              : t('bots.items.view.showMore', 'Show more')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  description: { marginTop: spacing.xs },
  settled: { paddingBottom: spacing.sm },
  clamped: { overflow: 'hidden' },
  disclosure: { minHeight: MIN_TAP_SIZE, justifyContent: 'center', alignItems: 'flex-start' },
  disclosureLabel: { ...type.footnote, fontWeight: '600', color: colors.textSecondary }
}))
