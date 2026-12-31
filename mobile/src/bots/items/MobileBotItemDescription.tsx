import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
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
import { useSystemTextScale } from '../../theme/use-system-text-scale'

const DESCRIPTION_LINES = 3
// The row itself is the 44pt tap target: hitSlop works on native only, and this page also renders on the web.
const MIN_TAP_SIZE = 44

/** The description's first three lines, then Show more; Markdown, as the desktop draws it, in the
 *  secondary text color so the title leads. */
export function MobileBotItemDescription({
  text,
  textScale = 1
}: {
  text: string
  textScale?: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const markdownStyles = useThemedStyles(markdownStylesSheet)
  const systemScale = useSystemTextScale()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [height, setHeight] = useState(0)
  const scale = systemScale * textScale
  const lineHeight =
    scaledMarkdownText(markdownStyles.paragraph, scale)?.lineHeight ??
    markdownStyles.paragraph.lineHeight
  const clampedHeight = DESCRIPTION_LINES * lineHeight
  const clamps = textCollapses(height, clampedHeight, lineHeight)
  return (
    // The disclosure row's height is the space under the text; without it, the header's own bottom pad.
    <View style={[styles.description, !clamps && styles.settled]}>
      <View style={!open && clamps ? [styles.clamped, { maxHeight: clampedHeight }] : undefined}>
        <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <MobileNativeChatMarkdown
            content={text}
            rangeSelectable={INLINE_TEXT_SELECTION}
            textScale={textScale}
            tone="quiet"
          />
        </View>
      </View>
      {clamps ? (
        <Pressable
          onPress={() => setOpen(!open)}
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
