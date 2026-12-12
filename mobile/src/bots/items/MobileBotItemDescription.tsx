import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { MobileNativeChatMarkdown } from '../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../platform/text-selection/inline-text-selection'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

const DESCRIPTION_LINES_HEIGHT = 3 * 20
// The row itself is the 44pt tap target: hitSlop works on native only, and this page also renders on the web.
const MIN_TAP_SIZE = 44

/** The description's first three lines, then Show more; Markdown, as the desktop draws it, in the
 *  secondary text color so the title leads. */
export function MobileBotItemDescription({ text }: { text: string }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [measured, setMeasured] = useState<{ text: string; height: number } | null>(null)
  const widthRef = useRef(0)
  const height = measured?.text === text ? measured.height : 0
  const clamps = height > DESCRIPTION_LINES_HEIGHT + 4
  // Ignore clamped measurements: Yoga constrains the child to maxHeight, which would unclamp it in a loop.
  const setHeight = (nextHeight: number) => {
    if (!open && clamps) {
      return
    }
    if (!measured || measured.text !== text || Math.abs(measured.height - nextHeight) > 1) {
      setMeasured({ text, height: nextHeight })
    }
  }
  return (
    // The disclosure row's height is the space under the text; without it, the header's own bottom pad.
    <View style={[styles.description, !clamps && styles.settled]}>
      <View style={!open && clamps ? styles.clamped : undefined}>
        <View
          onLayout={({
            nativeEvent: {
              layout: { width, height }
            }
          }) => {
            const previousWidth = widthRef.current
            if (width > 0) {
              widthRef.current = width
            }
            if (
              !open &&
              clamps &&
              previousWidth > 0 &&
              width > 0 &&
              Math.abs(previousWidth - width) > 1
            ) {
              setMeasured(null)
              return
            }
            setHeight(height)
          }}
        >
          <MobileNativeChatMarkdown
            content={text}
            rangeSelectable={INLINE_TEXT_SELECTION}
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
  clamped: { maxHeight: DESCRIPTION_LINES_HEIGHT, overflow: 'hidden' },
  disclosure: { minHeight: MIN_TAP_SIZE, justifyContent: 'center', alignItems: 'flex-start' },
  disclosureLabel: { ...type.footnote, fontWeight: '600', color: colors.textSecondary }
}))
